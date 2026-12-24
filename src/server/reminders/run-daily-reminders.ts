import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isPaymentDueReminderDay,
  isOverdue,
  resolvePaymentDueLeadDays,
  shouldSendOverdueAlert,
  type StatementStatus,
} from "@/server/reminders/compute-due-reminders";
import {
  isLeadReminderDay,
  isMeterReadingReminderDay,
  isMonthlyMeterReading,
  matchedLeadDays,
  resolveContractExpiryLeadDays,
  resolveInventoryActionByLeadDays,
  resolveMeterReadingLeadDays,
  resolveMeterReadingWindowStartDay,
  resolveRateReviewLeadDays,
  hasLaterSchedule,
} from "@/server/reminders/compute-lead-reminders";
import { notifyPaymentDueReminder } from "@/server/notifications/notify-payment-due-reminder";
import { notifyOverdueStatement } from "@/server/notifications/notify-overdue-statement";
import { notifyMeterReadingReminder } from "@/server/notifications/notify-meter-reading-reminder";
import { notifyContractExpiry } from "@/server/notifications/notify-contract-expiry";
import { notifyRateReview } from "@/server/notifications/notify-rate-review";
import { notifyInventoryActionBy } from "@/server/notifications/notify-inventory-action-by";
import { runStatementAutoDraft } from "@/server/reminders/run-statement-auto-draft";
import { runScheduledReconfirmation } from "@/server/reminders/run-scheduled-reconfirmation";
import type { CronRunLog } from "@/server/reminders/cron-run-log";
import { collectProblems, errorMessage, reportProblem } from "@/server/reminders/problem-collector";
import { createPropertyModuleLookup } from "@/server/modules/get-modules";
import type { OptionalModule } from "@/lib/modules";

// The body of the daily cron (/api/cron/daily-reminders), separate from the
// route so its failure handling can be unit-tested.
//
// B-60: a run is "ok" only if nothing inside it failed. Each phase, and each
// statement/tenancy/contract inside a phase, fails on its own: the problem is
// recorded, everything else still runs, and the run then finishes "failed" so
// the health check goes red. The phase list only ever gets counts — the health
// check prints it into this public repo's CI logs; messages go to
// cron_runs.error.
//
// Each phase logs its duration and is recorded in cron_runs (B-50):
// Hobby keeps runtime logs ~30 min, so the run row — 'running' until the
// last phase, with every completed phase listed — is the durable clue to
// where a timed-out run stalled.
export async function runDailyReminders(
  service: SupabaseClient,
  today: string,
  runLog: CronRunLog,
): Promise<{ problems: string[]; results: Record<string, unknown> }> {
  const problems: string[] = [];
  let results: Record<string, unknown> = {};

  await collectProblems(problems, async () => {
    const phase = async (name: string, run: () => Promise<Record<string, unknown>>) => {
      const started = Date.now();
      const problemsBefore = problems.length;
      console.log("daily-reminders: phase start", name);
      let result: Record<string, unknown> = {};
      try {
        result = await run();
      } catch (err) {
        reportProblem(`daily-reminders: phase ${name} failed`, errorMessage(err));
      }
      const ms = Date.now() - started;
      const failed = problems.length - problemsBefore;
      results = { ...results, ...result };
      if (failed) result = { ...result, problems: failed };
      console.log("daily-reminders: phase done", name, `${ms} ms`, JSON.stringify(result));
      await runLog.phaseDone({ phase: name, ms, result });
    };

    const moduleOn = createModuleCheck(service);
    await phase("statements", () => runStatementReminders(service, today, moduleOn));
    await phase("leadReminders", () => runLeadReminders(service, today, moduleOn));
    // Billing is core (no switch): auto-draft always runs.
    await phase("autoDraft", () => runStatementAutoDraft(service, today));
    await phase("reconfirmation", () =>
      runScheduledReconfirmation(service, today, async (propertyId) => moduleOn(propertyId, "inventory")),
    );
  });

  // Bounded: a database outage could fail every row of every phase.
  const summary = problems.slice(0, 20).join("\n") + (problems.length > 20 ? `\n… and ${problems.length - 20} more` : "");
  await runLog.finish(problems.length ? "failed" : "ok", problems.length ? summary : undefined);
  return { problems, results };
}

/** One failing row is reported and skipped; the rest still get their turn. */
async function forEachReporting<T extends { id: string }>(what: string, rows: T[], run: (row: T) => Promise<void>) {
  for (const row of rows) {
    try {
      await run(row);
    } catch (err) {
      reportProblem(`daily-reminders: ${what} ${row.id} failed`, errorMessage(err));
    }
  }
}

// B-45 / D-33: reminders are the "notifications" module (inventory
// reminders also need "inventory"); a property's module is on if any of its
// owners has it on. A failed lookup keeps the pre-switch behaviour (send)
// and logs — a broken settings read must not silently stop reminders.
type ModuleCheck = (propertyId: string | null, module: OptionalModule) => Promise<boolean>;
function createModuleCheck(service: SupabaseClient): ModuleCheck {
  const lookup = createPropertyModuleLookup(service);
  return async (propertyId, module) => {
    if (!propertyId) return true;
    try {
      return (await lookup(propertyId)).has(module);
    } catch (err) {
      reportProblem("daily-reminders: module lookup failed, assuming on", propertyId, errorMessage(err));
      return true;
    }
  };
}

// Has an in-app notification row for this entity+category already been
// written today? Guards against a same-day retry/manual re-trigger. Throws
// when it can't tell: guessing "no" would send the reminder twice, while a
// skipped one turns the run red and can be re-triggered by hand that day.
async function alreadyNotifiedToday(
  service: SupabaseClient,
  entityType: string,
  entityId: string,
  category: string,
  today: string,
): Promise<boolean> {
  const { data, error } = await service
    .from("notifications")
    .select("id")
    .eq("entity_type", entityType)
    .eq("entity_id", entityId)
    .eq("category", category)
    .gte("created_at", `${today}T00:00:00Z`)
    .limit(1);
  if (error) throw new Error(`already-notified lookup: ${error.message}`);
  return (data?.length ?? 0) > 0;
}

// --- payment-due + overdue (first cron batch, unchanged behaviour) ------
async function runStatementReminders(service: SupabaseClient, today: string, moduleOn: ModuleCheck) {
  const { data: statements, error } = await service
    .from("statements")
    .select("id, tenancy_id, property_id, status, due_date, issued_at")
    .in("status", ["issued", "partially_paid"])
    .not("due_date", "is", null);
  if (error) throw new Error(`failed to load statements: ${error.message}`);

  let remindersSent = 0;
  let overdueAlertsSent = 0;

  await forEachReporting("statement", statements ?? [], async (statement) => {
    if (!statement.due_date) return;
    if (!(await moduleOn(statement.property_id, "notifications"))) return;

    const { data: tenancy, error: tenancyError } = await service
      .from("tenancies")
      .select("reminder_lead_days")
      .eq("id", statement.tenancy_id)
      .maybeSingle();
    if (tenancyError) throw new Error(`tenancy lookup: ${tenancyError.message}`);
    const leadDays = resolvePaymentDueLeadDays(tenancy?.reminder_lead_days);

    // No date floor: "overdue" is checked against every earlier alert for
    // this statement, "amount_due" only against today's.
    const { data: existing, error: existingError } = await service
      .from("notifications")
      .select("category, created_at")
      .eq("entity_type", "statement")
      .eq("entity_id", statement.id)
      .in("category", ["amount_due", "overdue"]);
    // Without this list an overdue alert would go out again (D-41).
    if (existingError) throw new Error(`earlier alerts lookup: ${existingError.message}`);
    const amountDueSentToday = (existing ?? []).some(
      (n) => n.category === "amount_due" && n.created_at >= `${today}T00:00:00Z`,
    );
    const overdueEverAlerted = (existing ?? []).some((n) => n.category === "overdue");

    if (!amountDueSentToday && isPaymentDueReminderDay(statement.due_date, leadDays, today)) {
      await notifyPaymentDueReminder({ statementId: statement.id });
      remindersSent++;
    }

    if (
      shouldSendOverdueAlert(
        isOverdue(statement.status as StatementStatus, statement.due_date, today, statement.issued_at),
        overdueEverAlerted,
      )
    ) {
      await notifyOverdueStatement({ statementId: statement.id });
      overdueAlertsSent++;
    }
  });

  return { statementsChecked: statements?.length ?? 0, remindersSent, overdueAlertsSent };
}

// --- meter-reading / contract-expiry / rate-review / inventory action_by
async function runLeadReminders(service: SupabaseClient, today: string, moduleOn: ModuleCheck) {
  let meterReadingReminders = 0;
  let contractExpiryAlerts = 0;
  let rateReviewAlerts = 0;
  let inventoryActionByAlerts = 0;

  const { data: tenancies, error: tenanciesError } = await service
    .from("tenancies")
    .select("id, property_id, reminder_lead_days, meter_reading_config")
    .eq("status", "active");
  if (tenanciesError) throw new Error(`failed to load tenancies: ${tenanciesError.message}`);
  const activeTenancies = tenancies ?? [];
  // property_id -> a reminder_lead_days jsonb (first active tenancy on
  // that property); used for property-scoped entities (inventory items)
  // that have no tenancy of their own.
  const leadByProperty = new Map<string, unknown>();
  for (const t of activeTenancies) {
    if (t.property_id && !leadByProperty.has(t.property_id)) {
      leadByProperty.set(t.property_id, t.reminder_lead_days);
    }
  }

  // 1. meter-reading-window nudge — per active tenancy, to the tenant
  await forEachReporting("meter-reading reminder", activeTenancies, async (tenancy) => {
    if (!isMonthlyMeterReading(tenancy.meter_reading_config)) return;
    if (!(await moduleOn(tenancy.property_id, "notifications"))) return;
    const windowStartDay = resolveMeterReadingWindowStartDay(tenancy.meter_reading_config);
    const leadDays = resolveMeterReadingLeadDays(tenancy.reminder_lead_days);
    if (!isMeterReadingReminderDay(windowStartDay, leadDays, today)) return;
    if (await alreadyNotifiedToday(service, "tenancy", tenancy.id, "meter_reading", today)) return;
    await notifyMeterReadingReminder({ tenancyId: tenancy.id });
    meterReadingReminders++;
  });

  // 2. contract-expiry — per active contract, to owners, one per lead value
  const { data: contracts, error: contractsError } = await service
    .from("contracts")
    .select("id, tenancy_id, property_id, term_end")
    .eq("status", "active")
    .not("term_end", "is", null);
  // Reported, not thrown: the other reminder kinds still run.
  if (contractsError) reportProblem("daily-reminders: failed to load contracts", contractsError.message);
  const leadByTenancy = new Map(activeTenancies.map((t) => [t.id, t.reminder_lead_days]));
  await forEachReporting("contract-expiry alert", contracts ?? [], async (contract) => {
    if (!contract.term_end) return;
    if (!(await moduleOn(contract.property_id, "notifications"))) return;
    const leads = resolveContractExpiryLeadDays(leadByTenancy.get(contract.tenancy_id));
    const matched = matchedLeadDays(contract.term_end, leads, today);
    if (matched == null) return;
    if (await alreadyNotifiedToday(service, "contract", contract.id, "contract", today)) return;
    await notifyContractExpiry({ contractId: contract.id, leadDays: matched });
    contractExpiryAlerts++;
  });

  // 3. fixed-charge rate-review — per fixed charge_schedule with a valid_to
  const { data: schedules, error: schedulesError } = await service
    .from("charge_schedules")
    .select("id, tenancy_id, charge_type_id, property_id, valid_from, valid_to, charge_types!inner(kind)")
    .eq("charge_types.kind", "fixed");
  // Reported, not thrown: the other reminder kinds still run.
  if (schedulesError) reportProblem("daily-reminders: failed to load charge schedules", schedulesError.message);
  await forEachReporting("rate-review alert", schedules ?? [], async (schedule) => {
    if (!schedule.valid_to) return;
    // Already followed by a scheduled change → nothing to review.
    if (hasLaterSchedule(schedule, schedules ?? [])) return;
    if (!(await moduleOn(schedule.property_id, "notifications"))) return;
    const lead = resolveRateReviewLeadDays(leadByTenancy.get(schedule.tenancy_id));
    if (!isLeadReminderDay(schedule.valid_to, lead, today)) return;
    if (await alreadyNotifiedToday(service, "charge_schedule", schedule.id, "rate_review", today)) return;
    await notifyRateReview({ chargeScheduleId: schedule.id, leadDays: lead });
    rateReviewAlerts++;
  });

  // 4. inventory action_by — per active item with an action_by_date, to owners
  const { data: items, error: itemsError } = await service
    .from("inventory_items")
    .select("id, property_id, action_by_date")
    .eq("status", "active")
    .not("action_by_date", "is", null);
  // Reported, not thrown: the other reminder kinds still run.
  if (itemsError) reportProblem("daily-reminders: failed to load inventory items", itemsError.message);
  await forEachReporting("inventory alert", items ?? [], async (item) => {
    if (!item.action_by_date) return;
    if (!(await moduleOn(item.property_id, "notifications")) || !(await moduleOn(item.property_id, "inventory"))) return;
    const lead = resolveInventoryActionByLeadDays(leadByProperty.get(item.property_id));
    if (!isLeadReminderDay(item.action_by_date, lead, today)) return;
    if (await alreadyNotifiedToday(service, "inventory_item", item.id, "inventory", today)) return;
    await notifyInventoryActionBy({ inventoryItemId: item.id, leadDays: lead });
    inventoryActionByAlerts++;
  });

  return { meterReadingReminders, contractExpiryAlerts, rateReviewAlerts, inventoryActionByAlerts };
}
