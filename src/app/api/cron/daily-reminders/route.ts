import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { startCronRun } from "@/server/reminders/cron-run-log";
import { runDailyReminders } from "@/server/reminders/run-daily-reminders";

export const runtime = "nodejs";

// The single daily Vercel Cron target (vercel.json, 07:00 UTC). Public
// route — excluded from the auth-gating proxy matcher, same as api/health
// — with CRON_SECRET as its own bearer-token auth (Vercel's documented
// cron-security pattern). If CRON_SECRET isn't set, every request is
// rejected (fail-closed), not silently unauthenticated.
//
// ROADMAP Phase 4. Batches so far: payment-due reminders + overdue
// detection; then four lead-time reminder shapes (meter-reading-window
// nudge, contract-expiry, fixed-charge rate-review, inventory action_by);
// then statement auto-draft on month close (runStatementAutoDraft) plus a
// retroactive-issue grace on the overdue rule; and now the last shape —
// scheduled inventory-reconfirmation triggers (runScheduledReconfirmation),
// which unlike the others create campaign rows, opt-in per tenancy via
// reminder_lead_days.reconfirmation.intervalMonths. Every deferred cron
// shape from ROADMAP Phase 4 is now shipped.
//
// Every notify-*.ts call is best-effort/never-throws. The lead-time and
// payment-due predicates fire on exactly one calendar day, so their
// per-day idempotency guard only has to defend against a same-day manual
// re-trigger. The overdue alert is different: "overdue" stays true every
// day after the due date, so it is guarded per statement, not per day —
// it fires once, when the statement first goes overdue (B-50 hotfix,
// 2026-10-15; before that it re-sent every unpaid statement daily).
//
// Each phase logs its duration and is recorded in cron_runs (B-50):
// Hobby keeps runtime logs ~30 min, so the run row — 'running' until the
// last phase, with every completed phase listed — is the durable clue to
// where a timed-out run stalled. The health check alerts on it.

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const service = createServiceRoleClient();
  // UTC on purpose, unlike appToday(): the same-day repeat guards compare it
  // with UTC timestamps, and at 07:00 UTC both dates are the same.
  const today = new Date().toISOString().slice(0, 10);

  // Vercel Cron identifies itself by user agent. Manual triggers (curl,
  // the owner testing) are logged under their own job name so the health
  // check — which reads only "daily-reminders" — judges scheduled runs.
  const scheduled = request.headers.get("user-agent")?.startsWith("vercel-cron/") ?? false;
  const runLog = await startCronRun(service, scheduled ? "daily-reminders" : "daily-reminders:manual");
  const { problems, results } = await runDailyReminders(service, today, runLog);
  // The details stay in cron_runs.error and the server log.
  return NextResponse.json({ ok: problems.length === 0, problems: problems.length, ...results }, { status: problems.length ? 500 : 200 });
}
