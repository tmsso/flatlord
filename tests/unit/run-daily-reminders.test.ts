import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

// B-60: the daily cron must not record "ok" when something inside it failed,
// must keep going after a failure, and must never send or draft on a guess.
const notifyOverdueStatement = vi.fn();
const notifyPaymentDueReminder = vi.fn();
const createDraftStatementCore = vi.fn();
vi.mock("@/server/notifications/notify-overdue-statement", () => ({ notifyOverdueStatement: (p: unknown) => notifyOverdueStatement(p) }));
vi.mock("@/server/notifications/notify-payment-due-reminder", () => ({ notifyPaymentDueReminder: (p: unknown) => notifyPaymentDueReminder(p) }));
vi.mock("@/server/notifications/notify-meter-reading-reminder", () => ({ notifyMeterReadingReminder: vi.fn() }));
vi.mock("@/server/notifications/notify-contract-expiry", () => ({ notifyContractExpiry: vi.fn() }));
vi.mock("@/server/notifications/notify-rate-review", () => ({ notifyRateReview: vi.fn() }));
vi.mock("@/server/notifications/notify-inventory-action-by", () => ({ notifyInventoryActionBy: vi.fn() }));
vi.mock("@/server/notifications/notify-statement-drafted", () => ({ notifyStatementDrafted: vi.fn() }));
vi.mock("@/server/notifications/notify-statement-draft-blocked", () => ({ notifyStatementDraftBlocked: vi.fn() }));
vi.mock("@/server/notifications/notify-reconfirmation-scheduled", () => ({ notifyReconfirmationScheduled: vi.fn() }));
vi.mock("@/server/billing/create-draft-statement-core", () => ({ createDraftStatementCore: (...a: unknown[]) => createDraftStatementCore(...a) }));

import { runDailyReminders } from "@/server/reminders/run-daily-reminders";
import { collectProblems, reportProblem } from "@/server/reminders/problem-collector";

type Rows = Record<string, unknown[]>;

/** Every query on a table resolves to its rows, or to an error if the table is in `broken`. Filters are ignored. */
function fakeDb(rows: Rows, broken: string[] = []): SupabaseClient {
  const from = (table: string) => {
    const error = broken.includes(table) ? { message: `${table} is down` } : null;
    const list = rows[table] ?? [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "is", "not", "gte", "order", "limit"]) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: error ? null : (list[0] ?? null), error });
    chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: error ? null : list, error }).then(resolve);
    return chain;
  };
  return { from } as unknown as SupabaseClient;
}

function fakeLog() {
  return { phaseDone: vi.fn(async () => {}), finish: vi.fn(async () => {}) };
}

const TODAY = "2026-08-20";
const OWNER = { property_ownership: [{ person_id: "o" }], profiles: [{ enabled_modules: ["notifications", "inventory"] }] };
const OVERDUE = { id: "s1", tenancy_id: "t1", property_id: "p1", status: "issued", due_date: "2026-08-05", issued_at: "2026-07-31T10:00:00Z" };

beforeEach(() => {
  vi.clearAllMocks();
  createDraftStatementCore.mockResolvedValue({ statementId: "new" });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("runDailyReminders", () => {
  it("finishes ok and alerts once when everything works", async () => {
    const log = fakeLog();
    const { problems } = await runDailyReminders(fakeDb({ ...OWNER, statements: [OVERDUE] }), TODAY, log);
    expect(problems).toEqual([]);
    expect(notifyOverdueStatement).toHaveBeenCalledTimes(1);
    expect(log.finish).toHaveBeenCalledWith("ok", undefined);
  });

  it("finishes failed when a load fails, and still runs every phase", async () => {
    const log = fakeLog();
    const { problems } = await runDailyReminders(fakeDb(OWNER, ["statements"]), TODAY, log);
    expect(problems.join()).toContain("statements is down");
    expect(log.phaseDone).toHaveBeenCalledTimes(4);
    expect(log.finish).toHaveBeenCalledWith("failed", expect.stringContaining("statements is down"));
  });

  it("doesn't re-send an overdue alert when it can't see earlier ones", async () => {
    const log = fakeLog();
    await runDailyReminders(fakeDb({ ...OWNER, statements: [OVERDUE] }, ["notifications"]), TODAY, log);
    expect(notifyOverdueStatement).not.toHaveBeenCalled();
    expect(log.finish).toHaveBeenCalledWith("failed", expect.any(String));
  });

  it("doesn't draft a month when the meters can't be read", async () => {
    const tenancies = [{ id: "t1", unit_id: "u1", property_id: "p1" }];
    await runDailyReminders(fakeDb({ ...OWNER, tenancies }), TODAY, fakeLog());
    expect(createDraftStatementCore).toHaveBeenCalledTimes(1); // no meters at all: nothing to wait for
    createDraftStatementCore.mockClear();
    const log = fakeLog();
    await runDailyReminders(fakeDb({ ...OWNER, tenancies }, ["meters"]), TODAY, log);
    expect(createDraftStatementCore).not.toHaveBeenCalled();
    expect(log.finish).toHaveBeenCalledWith("failed", expect.stringContaining("meters is down"));
  });

  it("counts a failed send inside a notifier, without putting the message in the public phase list", async () => {
    notifyOverdueStatement.mockImplementation(async () => reportProblem("notifyOverdueStatement: send failed", "mailbox x@y.test unavailable"));
    const log = fakeLog();
    await runDailyReminders(fakeDb({ ...OWNER, statements: [OVERDUE] }), TODAY, log);
    expect(log.finish).toHaveBeenCalledWith("failed", expect.stringContaining("send failed"));
    expect(JSON.stringify(log.phaseDone.mock.calls)).not.toContain("x@y.test");
  });
});

describe("reportProblem", () => {
  it("records only real errors, and only inside collectProblems", async () => {
    const problems: string[] = [];
    reportProblem("outside", "boom");
    await collectProblems(problems, async () => {
      reportProblem("tenant has no login", undefined);
      reportProblem("send failed", "boom");
    });
    expect(problems).toEqual(["send failed: boom"]);
  });
});
