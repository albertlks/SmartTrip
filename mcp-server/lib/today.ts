/**
 * "Today" for a search, in the visitor's time zone (review finding #10). A deployed server runs in UTC, where a
 * Hawaii evening is already tomorrow, so "next weekend" and the weather's forecast split would be a day off.
 * Order: the time zone the browser sent, then SMARTTRIP_TIME_ZONE, then the server's own.
 */

let warned = false;

/** The time zone if it is a real IANA name (like "Pacific/Honolulu"), otherwise undefined. */
export function validTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || value.length > 64) return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** SMARTTRIP_TIME_ZONE when set and valid; otherwise undefined, meaning the server's own time zone. */
export function configuredTimeZone(): string | undefined {
  const raw = process.env.SMARTTRIP_TIME_ZONE?.trim();
  if (!raw) return undefined;
  const zone = validTimeZone(raw);
  if (!zone && !warned) {
    warned = true;
    console.error(`[time] SMARTTRIP_TIME_ZONE="${raw}" is not a time zone (try "Pacific/Honolulu"); using the server's own.`);
  }
  return zone;
}

/** Today as YYYY-MM-DD in the given time zone, falling back to SMARTTRIP_TIME_ZONE, then the server's. */
export function todayIn(timeZone?: string, now = new Date()): string {
  const zone = validTimeZone(timeZone) ?? configuredTimeZone();
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
