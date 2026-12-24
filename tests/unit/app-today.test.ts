import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { appToday } from "@/lib/app-today";

describe("appToday", () => {
  it("is already the new day and month just after midnight in Budapest (winter, UTC+1)", () => {
    expect(appToday(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
    expect(appToday(new Date("2026-12-31T22:59:00Z"))).toBe("2026-12-31");
  });
  it("follows summer time (UTC+2)", () => {
    expect(appToday(new Date("2026-07-31T22:30:00Z"))).toBe("2026-08-01");
    expect(appToday(new Date("2026-07-31T21:30:00Z"))).toBe("2026-07-31");
  });
  it("is the only way src/ gets today's date (the cron route explains its exception)", () => {
    const hits = execSync(String.raw`grep -rlE "new Date\(\)\.toISOString\(\)\.slice" src || true`, { encoding: "utf8" }).trim().split("\n");
    expect(hits.sort()).toEqual(["src/app/api/cron/daily-reminders/route.ts", "src/lib/app-today.ts"]);
  });
});
