import { describe, expect, it } from "vitest";
import { billableReadingDate, verifiedReadingDate } from "@/lib/billing/meter-replacement";

// B-55: a reading dated in a month that already has a statement would never
// be billed; it moves to the first open date instead.
describe("billableReadingDate", () => {
  it("keeps the date when its month has no statement", () => {
    expect(billableReadingDate({ readingDate: "2026-03-20", installedAt: "2025-01-01", statementMonths: ["2026-02-01"] })).toBe("2026-03-20");
  });
  it("moves a reading in an issued/drafted month to the 1st of the next month", () => {
    expect(billableReadingDate({ readingDate: "2026-03-20", installedAt: "2025-01-01", statementMonths: ["2026-02-01", "2026-03-01"] })).toBe("2026-04-01");
  });
  it("moves past the latest billed month, across a year end", () => {
    expect(billableReadingDate({ readingDate: "2026-11-30", installedAt: null, statementMonths: ["2026-12-01"] })).toBe("2027-01-01");
  });
  it("never dates a reading before its meter's installation (future-dated replacement)", () => {
    expect(billableReadingDate({ readingDate: "2026-03-20", installedAt: "2026-04-01", statementMonths: [] })).toBe("2026-04-01");
  });
});

// B-58: same rule at verification, unless a later reading already closed the month.
describe("verifiedReadingDate", () => {
  const base = { readingDate: "2026-11-10", createdAt: "2026-11-10T10:00:00Z", installedAt: "2025-01-01", statementMonths: ["2026-11-01"] };
  it("keeps the date while the month is open", () => {
    expect(verifiedReadingDate({ ...base, statementMonths: ["2026-10-01"], verifiedReadings: [] })).toBe("2026-11-10");
  });
  it("moves a reading whose month was drafted while it waited", () => {
    expect(verifiedReadingDate({ ...base, verifiedReadings: [{ readingDate: "2026-10-28", createdAt: "2026-10-28T10:00:00Z" }] })).toBe("2026-12-01");
  });
  it("leaves a reading superseded by a later verified one where it is", () => {
    expect(verifiedReadingDate({ ...base, verifiedReadings: [{ readingDate: "2026-11-25", createdAt: "2026-11-25T10:00:00Z" }] })).toBe("2026-11-10");
    expect(verifiedReadingDate({ ...base, verifiedReadings: [{ readingDate: "2026-11-10", createdAt: "2026-11-10T11:00:00Z" }] })).toBe("2026-11-10");
  });
  it("moves a same-day correction taken after the billed reading", () => {
    expect(verifiedReadingDate({ ...base, verifiedReadings: [{ readingDate: "2026-11-10", createdAt: "2026-11-10T09:00:00Z" }] })).toBe("2026-12-01");
  });
  it("moves it even when next month's reading is already verified (that one stays latest)", () => {
    expect(verifiedReadingDate({ ...base, verifiedReadings: [{ readingDate: "2026-12-20", createdAt: "2026-12-20T10:00:00Z" }] })).toBe("2026-12-01");
  });
});
