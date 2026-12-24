import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { signUrls } from "@/lib/supabase/sign-urls";
import { pickActiveSchedule, type ChargeScheduleInput } from "@/lib/billing/compute-statement";
import { MeterVerificationPanel, type AdminMeterRow } from "@/components/meter-verification-panel";
import { assertNoQueryError } from "@/lib/supabase/require-row";
import { appToday } from "@/lib/app-today";

function nextMonthStart(periodMonth: string): string {
  const [year, month] = periodMonth.split("-").map(Number);
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return next;
}

export default async function AdminMeterVerificationPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenancyId: string }>;
  searchParams: Promise<{ month?: string }>;
}) {
  const { tenancyId } = await params;
  const { month } = await searchParams;
  const supabase = await createClient();

  const { data: tenancy, error: tenancyError } = await supabase
    .from("tenancies")
    .select("id, unit_id, persons(given_name, family_name), properties(address_line)")
    .eq("id", tenancyId)
    .maybeSingle();
  assertNoQueryError("meters/[tenancyId]", tenancyError);
  if (!tenancy) notFound();

  const periodMonth = month ?? appToday().slice(0, 7);
  const periodStart = `${periodMonth}-01`;
  const periodEnd = nextMonthStart(periodMonth);
  const person = Array.isArray(tenancy.persons) ? tenancy.persons[0] : tenancy.persons;

  // Stage 1: everything that only needs `tenancy` (already fetched above)
  // — independent of each other, run concurrently (BACKLOG.md B-02).
  const today = appToday();
  const [{ data: meterRows }, { data: scheduleRows }] = await Promise.all([
    supabase.from("meters").select("id, label, base_value, charge_type_id").eq("unit_id", tenancy.unit_id)
      // B-55: by date window, so a future-dated replacement shows the old meter until the swap.
      .lte("installed_at", today)
      .or(`removed_at.is.null,removed_at.gt.${today}`)
      .throwOnError(),
    // Owner has full charge_schedules access — the rate this period's
    // statement will actually use, via the same pickActiveSchedule rule.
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

  // Stage 2: depends on stage-1 results (meterIds, chargeTypeIds) —
  // independent of each other.
  const [{ data: chargeTypeRows }, { data: monthReadingRows }, { data: priorVerifiedRows }] = await Promise.all([
    chargeTypeIds.length ? supabase.from("charge_types").select("id, unit, code").in("id", chargeTypeIds).throwOnError() : Promise.resolve({ data: [] }),
    meterIds.length
      ? supabase
          .from("meter_readings")
          .select("id, meter_id, entered_value, confirmed_value, ocr_value, ocr_confidence, photo_path, status, created_at")
          .in("meter_id", meterIds)
          .gte("reading_date", periodStart)
          .lt("reading_date", periodEnd)
          .throwOnError()
      : Promise.resolve({ data: [] }),
    // Previous value = latest verified reading strictly before this
    // period, falling back to the meter's base_value — same anchor the
    // billing engine (findFromValue in compute-statement.ts) uses.
    meterIds.length
      ? supabase
          .from("meter_readings")
          .select("meter_id, confirmed_value, reading_date")
          .in("meter_id", meterIds)
          .eq("status", "verified")
          .lt("reading_date", periodStart)
          .order("reading_date", { ascending: false })
          .order("created_at", { ascending: false })
          .throwOnError()
      : Promise.resolve({ data: [] }),
  ]);
  const unitByChargeType = new Map((chargeTypeRows ?? []).map((ct) => [ct.id, ct.unit ?? ""]));
  const codeByChargeType = new Map((chargeTypeRows ?? []).map((ct) => [ct.id, ct.code as string | null]));

  const previousByMeter = new Map<string, { value: number; date: string }>();
  for (const r of priorVerifiedRows ?? []) {
    if (!previousByMeter.has(r.meter_id) && r.confirmed_value != null) {
      previousByMeter.set(r.meter_id, { value: Number(r.confirmed_value), date: r.reading_date });
    }
  }

  const readingsByMeter = new Map<string, typeof monthReadingRows>();
  for (const r of monthReadingRows ?? []) {
    const list = readingsByMeter.get(r.meter_id) ?? [];
    list.push(r);
    readingsByMeter.set(r.meter_id, list);
  }

  const photoPaths = (monthReadingRows ?? []).map((r) => r.photo_path).filter((p): p is string => p != null);

  // Stage 3: depends on stage-2 results (photoPaths).
  const { data: signedUrls } = photoPaths.length
    ? await signUrls(supabase, "meter-photos", photoPaths)
    : { data: [] };
  const signedUrlByPath = new Map((signedUrls ?? []).map((s) => [s.path, s.signedUrl]));

  const meterRowsForPanel: AdminMeterRow[] = meters.map((m) => {
    const previous = previousByMeter.get(m.id);
    const activeSchedule = pickActiveSchedule(schedules, m.charge_type_id, periodStart);
    return {
      id: m.id,
      label: m.label,
      unit: unitByChargeType.get(m.charge_type_id) ?? "",
      previousValue: previous ? previous.value : Number(m.base_value),
      previousDate: previous ? previous.date : null,
      ratePerUnit: activeSchedule?.ratePerUnit ?? null,
      kind: codeByChargeType.get(m.charge_type_id) ?? null,
      readings: (readingsByMeter.get(m.id) ?? []).map((r) => ({
        id: r.id,
        enteredValue: Number(r.entered_value),
        confirmedValue: r.confirmed_value == null ? null : Number(r.confirmed_value),
        ocrValue: r.ocr_value == null ? null : Number(r.ocr_value),
        ocrConfidence: r.ocr_confidence == null ? null : Number(r.ocr_confidence),
        status: r.status,
        createdAt: r.created_at,
        photoUrl: r.photo_path ? (signedUrlByPath.get(r.photo_path) ?? null) : null,
      })),
    };
  });

  type PropertyRef = { address_line: string | null };
  const propertyRef = tenancy.properties as unknown as PropertyRef | PropertyRef[] | null;
  const address = (Array.isArray(propertyRef) ? propertyRef[0] : propertyRef)?.address_line ?? null;
  // Latest submission time this month, for the header ("Submitted … by …").
  const submittedAt = (monthReadingRows ?? []).map((r) => r.created_at).sort().at(-1) ?? null;

  return (
    <MeterVerificationPanel
      address={address}
      submittedAt={submittedAt}
      tenancyId={tenancy.id}
      tenantName={person ? `${person.given_name} ${person.family_name}` : "—"}
      periodMonth={periodMonth}
      meters={meterRowsForPanel}
    />
  );
}
