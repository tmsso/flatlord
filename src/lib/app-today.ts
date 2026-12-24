import { APP_TIME_ZONE } from "@/i18n/config";

/**
 * Today's date in the app's time zone, "YYYY-MM-DD" (D-22). Use this instead
 * of `new Date().toISOString().slice(0, 10)`, which is the UTC date: for the
 * first one or two hours of a day in Budapest that is still yesterday, and on
 * the 1st it is the previous billing month. Works on the server and in the
 * browser.
 */
export function appToday(now: Date = new Date()): string {
  // formatToParts, not a locale whose format happens to look like ISO.
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: APP_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
