export const locales = ["hu", "en"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "hu";
export const localeCookieName = "NEXT_LOCALE";

export function isLocale(value: string | undefined): value is Locale {
  return !!value && (locales as readonly string[]).includes(value);
}

// D-22: the app shows and decides dates in one zone, not the server's (UTC
// on Vercel) and not the browser's.
export const APP_TIME_ZONE = "Europe/Budapest";
