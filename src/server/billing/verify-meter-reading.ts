"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requireOwnerPersonId } from "@/server/auth/require-owner";
import { fail, type ActionResult } from "@/lib/action-result";
import { verifiedReadingDate } from "@/lib/billing/meter-replacement";
import { logAudit } from "@/server/audit/log";

const VerifyMeterReadingSchema = z.object({
  readingId: z.string().uuid(),
  confirmedValue: z.number(),
});

interface MeterRef {
  unit_id: string;
  installed_at: string | null;
}

// No ≥previous constraint here — verification is the trusted correction
// point, unconstrained by design. This *is* how admin override actually
// happens for a genuinely bad tenant entry: verify a different value, no
// separate override flag needed at this step (see submit-meter-reading.ts
// for where the ≥previous check does apply, at entry time).
export async function verifyMeterReading(input: { readingId: string; confirmedValue: number }): Promise<ActionResult<{ redatedTo?: string }>> {
  const parsed = VerifyMeterReadingSchema.parse(input);
  const supabase = await createClient();

  // Fails fast for a non-owner and resolves confirmed_by (a persons.id).
  const { personId } = await requireOwnerPersonId(supabase);

  // B-58: the reading's month may have been drafted while it was waiting;
  // move it to the first open date so the next draft bills it. Everything
  // here goes through the owner's own RLS (an owner sees drafts and every
  // tenancy of their unit).
  const { data: reading, error: readingError } = await supabase
    .from("meter_readings")
    .select("meter_id, reading_date, created_at, status, meters(unit_id, installed_at)")
    .eq("id", parsed.readingId)
    .maybeSingle();
  if (readingError) throw new Error(readingError.message);
  if (!reading || reading.status !== "submitted") return fail("readingNotPending");
  const meterRef = reading.meters as unknown as MeterRef | MeterRef[] | null;
  const meter = Array.isArray(meterRef) ? meterRef[0] : meterRef;
  if (!meter) throw new Error("Meter not found for reading");
  const [statementsRes, verifiedRes] = await Promise.all([
    supabase
      .from("statements")
      .select("period_month, tenancies!inner(unit_id)")
      .eq("tenancies.unit_id", meter.unit_id)
      .is("voided_at", null),
    supabase.from("meter_readings").select("reading_date, created_at").eq("meter_id", reading.meter_id).eq("status", "verified"),
  ]);
  if (statementsRes.error) throw new Error(statementsRes.error.message);
  if (verifiedRes.error) throw new Error(verifiedRes.error.message);
  const readingDate = verifiedReadingDate({
    readingDate: reading.reading_date,
    createdAt: reading.created_at,
    installedAt: meter.installed_at,
    statementMonths: (statementsRes.data ?? []).map((s) => s.period_month as string),
    verifiedReadings: (verifiedRes.data ?? []).map((r) => ({ readingDate: r.reading_date, createdAt: r.created_at })),
  });

  // RLS (owner_update_meter_readings) remains the real enforcement.
  // Only a submitted reading can be verified (B-59): a verified one may
  // already be billed, and the UI guard alone was bypassed by a shortcut.
  // The filter is part of the UPDATE, so two decisions can't race.
  const { data: updated, error } = await supabase
    .from("meter_readings")
    .update({
      confirmed_value: parsed.confirmedValue,
      confirmed_by: personId,
      confirmed_at: new Date().toISOString(),
      status: "verified",
      reading_date: readingDate,
    })
    .eq("id", parsed.readingId)
    .eq("status", "submitted")
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!updated) return fail("readingNotPending");
  if (readingDate === reading.reading_date) return { ok: true };
  await logAudit(supabase, {
    entityType: "meter_reading",
    entityId: parsed.readingId,
    actorId: personId,
    action: "reading_redate",
    before: { readingDate: reading.reading_date },
    after: { readingDate },
  });
  return { ok: true, redatedTo: readingDate };
}
