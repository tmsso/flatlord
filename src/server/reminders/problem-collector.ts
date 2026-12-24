import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

// B-60: how the daily cron finds out that something inside it failed.
//
// The notify-*.ts modules never throw, on purpose: a failed email must not
// roll back the action that triggered it. That also meant the cron recorded
// "ok" when nothing had been sent. AsyncLocalStorage (Node's per-call-chain
// storage) lets the cron open a list that every reportProblem() further
// down adds to, without passing a parameter through a dozen modules that
// ordinary server actions also use. Outside the cron there is no list and
// reportProblem() is just console.error.
const store = new AsyncLocalStorage<string[]>();

/**
 * Log a failure and, inside collectProblems(), record it. The last detail is
 * the error message; when it is missing the case isn't an error (e.g. the
 * tenant simply has no login), so it is only logged.
 */
export function reportProblem(context: string, ...details: (string | undefined | null)[]) {
  console.error(context, ...details);
  const message = details.at(-1);
  if (message) store.getStore()?.push(`${context}: ${message}`);
}

/** Run `fn`, gathering every reportProblem() made while it runs into `problems`. */
export function collectProblems<T>(problems: string[], fn: () => Promise<T>): Promise<T> {
  return store.run(problems, fn);
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
