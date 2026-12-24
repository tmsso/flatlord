import { describe, expect, it } from "vitest";
import { pendingReadingMonths } from "@/lib/billing/pending-readings";

const r = (meterId: string, readingDate: string, createdAt: string, status: "submitted" | "verified" | "rejected") => ({
  id: `${meterId}-${createdAt}`,
  meterId,
  readingDate,
  createdAt: `${createdAt}T10:00:00Z`,
  status,
});

describe("pendingReadingMonths", () => {
  it("groups by month, including a reading redated to next month", () => {
    expect(
      pendingReadingMonths([
        r("a", "2027-01-01", "2026-12-24", "submitted"),
        r("a", "2026-12-20", "2026-12-20", "submitted"),
        r("b", "2026-12-20", "2026-12-19", "submitted"),
      ]),
    ).toEqual([
      { month: "2026-12", count: 2, since: "2026-12-19T10:00:00Z" },
      { month: "2027-01", count: 1, since: "2026-12-24T10:00:00Z" },
    ]);
  });
  it("ignores a submission that a later reading replaced, and rejected or verified ones", () => {
    expect(
      pendingReadingMonths([
        r("a", "2026-12-10", "2026-12-10", "submitted"),
        r("a", "2026-12-12", "2026-12-12", "verified"),
        r("b", "2026-12-12", "2026-12-12", "rejected"),
      ]),
    ).toEqual([]);
  });
});
