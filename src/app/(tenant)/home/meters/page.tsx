import { getFormatter, getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentProfile } from "@/lib/auth/current-profile";
import { getTenantModules } from "@/server/modules/get-modules";
import { pickActiveSchedule, type ChargeScheduleInput } from "@/lib/billing/compute-statement";
import { MeterReadingFlow, type MeterFlowMeter } from "@/components/meter-reading-flow";
import { resolveMeterReadingWindow } from "@/server/reminders/compute-lead-reminders";
import { appToday } from "@/lib/app-today";

export default async function TenantMetersPage() {
  const supabase = await createClient();
  const profile = await getCurrentProfile(supabase);

  const { data: tenancy } = await supabase
    .from("tenancies")
    .select("id, unit_id, meter_reading_config")
    .eq("primary_tenant_id", profile.personId)
    .eq("status", "active")
    // Newest first: .maybeSingle() fails on two rows (B-11).
    .order("term_start", { ascending: false })
    .limit(1)
    .maybeSingle()
    .throwOnError();

  if (!tenancy) {
    return <MeterReadingFlow tenancyId={null} meters={[]} />;
  }

  // Stage 1: everything that only needs `tenancy` (already fetched above)
  // — independent of each other, run concurrently (BACKLOG.md B-02).
  const today = appToday();
  const [{ data: meterRows }, { data: scheduleRows }] = await Promise.all([
    supabase.from("meters").select("id, label, base_value, charge_type_id").eq("unit_id", tenancy.unit_id)
      // B-55: by date window, so a future-dated replacement shows the old meter until the swap.
      .lte("installed_at", today)
      .or(`removed_at.is.null,removed_at.gt.${today}`)
      .throwOnError(),
    // D1: tenant_scope_metered_charge_schedules (0011) grants read access to
    // just the currently active metered rate for this tenancy — nothing
    // else. pickActiveSchedule applies the same "covers today" rule the
    // billing engine itself uses, so the estimate can't drift from what
    // actually gets billed.
    supabase.from("charge_schedules").select("id, charge_type_id, amount, rate_per_unit, valid_from, valid_to").eq("tenancy_id", tenancy.id).throwOnError(),
  ]);
  const meters = meterRows ?? [];
  const meterIds = meters.map((m) => m.id);
  const chargeTypeIds = [...new Set(meters.map((m) => m.charge_type_id))];
  const schedules: ChargeScheduleInput[] = (scheduleRows ?? []).map((s) => ({
    id: s.id,
    chargeTypeId: s.charge_type_id,
    amount: s.amount,
    ratePerUnit: s.rate_per_unit == null ? null : Number(s.rate_per_unit),
    validFrom: s.valid_from,
    validTo: s.valid_to,
  }));

  const currentMonthPrefix = appToday().slice(0, 7);

  // Stage 2: depends on stage-1 results (meterIds, chargeTypeIds) —
  // independent of each other.
  const [{ data: chargeTypeRows }, { data: verifiedReadings }, { data: thisMonthReadings }] = await Promise.all([
    chargeTypeIds.length ? supabase.from("charge_types").select("id, unit, code").in("id", chargeTypeIds).throwOnError() : Promise.resolve({ data: [] }),
    // Previous value = latest verified reading's confirmed_value, falling
    // back to the meter's base_value — same anchor submit-meter-reading.ts
    // uses server-side for the ≥previous check, so the display here and the
    // authoritative check line up.
    meterIds.length
      ? supabase
          .from("meter_readings")
          .select("meter_id, confirmed_value, reading_date, created_at")
          .in("meter_id", meterIds)
          .eq("status", "verified")
          .order("reading_date", { ascending: false })
          .order("created_at", { ascending: false })
          .throwOnError()
      : Promise.resolve({ data: [] }),
    meterIds.length
      ? supabase
          .from("meter_readings")
          .select("meter_id, reading_date, status, created_at")
          .in("meter_id", meterIds)
          .gte("reading_date", `${currentMonthPrefix}-01`)
          .order("created_at", { ascending: false })
          .throwOnError()
      : Promise.resolve({ data: [] }),
  ]);
  const unitByChargeType = new Map((chargeTypeRows ?? []).map((ct) => [ct.id, ct.unit ?? ""]));
  const codeByChargeType = new Map((chargeTypeRows ?? []).map((ct) => [ct.id, ct.code as string | null]));

  const latestVerifiedByMeter = new Map<string, { value: number; date: string }>();
  for (const r of verifiedReadings ?? []) {
    if (!latestVerifiedByMeter.has(r.meter_id) && r.confirmed_value != null) {
      latestVerifiedByMeter.set(r.meter_id, { value: Number(r.confirmed_value), date: r.reading_date });
    }
  }
  // A meter counts as done this month only if its latest reading is
  // submitted or verified. A rejected one ("Ask for retake") must reopen
  // the meter, or the tenant could never resubmit and the admin's batch
  // could never reach all-verified.
  const latestThisMonth = new Map<string, string>();
  for (const r of thisMonthReadings ?? []) {
    if (!latestThisMonth.has(r.meter_id)) latestThisMonth.set(r.meter_id, r.status);
  }
  const doneThisMonth = new Set([...latestThisMonth].filter(([, status]) => status !== "rejected").map(([id]) => id));
  const retakeRequested = new Set([...latestThisMonth].filter(([, status]) => status === "rejected").map(([id]) => id));


  const flowMeters: MeterFlowMeter[] = meters.map((m) => {
    const verified = latestVerifiedByMeter.get(m.id);
    const activeSchedule = pickActiveSchedule(schedules, m.charge_type_id, today);
    return {
      id: m.id,
      label: m.label,
      unit: unitByChargeType.get(m.charge_type_id) ?? "",
      previousValue: verified ? verified.value : Number(m.base_value),
      previousDate: verified ? verified.date : null,
      ratePerUnit: activeSchedule?.ratePerUnit ?? null,
      doneThisMonth: doneThisMonth.has(m.id),
      retakeRequested: retakeRequested.has(m.id),
      kind: codeByChargeType.get(m.charge_type_id) ?? null,
    };
  });

  const readingWindow = resolveMeterReadingWindow(tenancy.meter_reading_config, today);
  const t = await getTranslations("meterReadings");
  const format = await getFormatter();

  return (
    <MeterReadingFlow
      tenancyId={tenancy.id}
      canMessageOwner={(await getTenantModules(supabase, profile.personId)).has("requests")}
      meters={flowMeters}
      readingWindowLabel={t("windowLabel", {
        range: format.dateTimeRange(new Date(`${readingWindow.start}T00:00:00Z`), new Date(`${readingWindow.end}T00:00:00Z`), {
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        }),
      })}
    />
  );
}
