import { computeMeterBatchProgress, type MeterBatchReadingInput } from "@/lib/billing/compute-meter-batch-progress";

export interface PendingReadingMonth {
  /** "YYYY-MM" */
  month: string;
  /** Meters whose latest reading in that month is waiting for the owner. */
  count: number;
  /** When the oldest of them was submitted. */
  since: string;
}

/**
 * B-57: readings waiting for verification, per month, oldest month first.
 * Counts what the verification page can act on — each meter's latest reading
 * in the month — so an older leftover submission, which that page doesn't
 * show, never becomes a task that can't be finished.
 */
export function pendingReadingMonths(readings: (MeterBatchReadingInput & { readingDate: string })[]): PendingReadingMonth[] {
  const byMonth = new Map<string, typeof readings>();
  for (const r of readings) {
    const month = r.readingDate.slice(0, 7);
    byMonth.set(month, [...(byMonth.get(month) ?? []), r]);
  }
  return [...byMonth.entries()]
    .map(([month, rows]) => {
      const { latestByMeter } = computeMeterBatchProgress([], rows);
      const pending = Object.values(latestByMeter).filter((r) => r.status === "submitted");
      return { month, count: pending.length, since: pending.map((r) => r.createdAt).sort()[0] ?? "" };
    })
    .filter((m) => m.count > 0)
    .sort((a, b) => a.month.localeCompare(b.month));
}
