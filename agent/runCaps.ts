import { createHash } from "node:crypto";
import { capRunsPerDay, capRunsPerIpHour, capRunsPerSessionDay, capTokensPerDay } from "../mcp-server/lib/limits";
import { storageFor } from "../mcp-server/lib/storage";

/**
 * The site-wide caps on searches (Issue 061), checked by the run route before a run starts: per IP address per hour,
 * per access-code session per day, all searches per day, and the day's model tokens. Counted in the "counters"
 * storage area, so every server instance shares them.
 *
 * Each count is reserved before it is checked (increment, then compare), so parallel requests can't slip past a cap.
 * A refused request keeps its reserved slot: the counters count attempts, and hammering a cap only keeps it closed.
 * The narrowest cap is reserved first, so one busy address fills its own hourly cap before the site's daily one.
 */

export type CapResult = { ok: true } | { ok: false; cap: "ip" | "session" | "site" | "tokens"; message: string };

const HOUR_MS = 60 * 60 * 1000;
const store = () => storageFor("counters");

/** "2026-12-10" and "2026-12-10T21": UTC, so every instance agrees on the window. */
const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);
const hourOf = (now: number) => new Date(now).toISOString().slice(0, 13);
/** Addresses and session ids are stored only as hashes. */
const hashed = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);

const ipKey = (ip: string, now: number) => `cap-ip-${hashed(ip)}-${hourOf(now)}`;
const sessionKey = (sid: string, now: number) => `cap-session-${hashed(sid)}-${dayOf(now)}`;
const siteKey = (now: number) => `cap-runs-${dayOf(now)}`;
const tokensKey = (now: number) => `cap-tokens-${dayOf(now)}`;

// Kept a little past their window, then they expire by themselves.
const HOUR_TTL = 2 * 60 * 60;
const DAY_TTL = 2 * 24 * 60 * 60;

const SAVED_STILL_OPEN = "Saved searches are still open.";

function minutesToNextHour(now: number): number {
  return Math.max(1, Math.ceil((HOUR_MS - (now % HOUR_MS)) / 60_000));
}

/**
 * Reserves one search for this address and session, or says which cap is reached. sessionId is absent when no code
 * is needed (development), so only the address and site caps apply.
 */
export async function reserveRun({ ip, sessionId, now = Date.now() }: { ip: string; sessionId?: string; now?: number }): Promise<CapResult> {
  // The day's tokens are only read here: a run adds what it used when it ends (recordRunTokens).
  const tokens = (await store().get<number>(tokensKey(now))) ?? 0;
  if (tokens >= capTokensPerDay()) {
    return { ok: false, cap: "tokens", message: `Demo limit reached: today's AI budget is used up. ${SAVED_STILL_OPEN} Try again tomorrow.` };
  }
  const perIp = capRunsPerIpHour();
  if ((await store().increment(ipKey(ip, now), HOUR_TTL)) > perIp) {
    const wait = minutesToNextHour(now);
    return {
      ok: false,
      cap: "ip",
      message: `Demo limit reached: at most ${perIp} searches an hour from one connection. ${SAVED_STILL_OPEN} Try again in ${wait} minute${wait === 1 ? "" : "s"}.`,
    };
  }
  if (sessionId) {
    const perSession = capRunsPerSessionDay();
    if ((await store().increment(sessionKey(sessionId, now), DAY_TTL)) > perSession) {
      return { ok: false, cap: "session", message: `Demo limit reached: this access code has run its ${perSession} searches for today. Try again tomorrow.` };
    }
  }
  const perDay = capRunsPerDay();
  if ((await store().increment(siteKey(now), DAY_TTL)) > perDay) {
    return { ok: false, cap: "site", message: `Demo limit reached: this site has run its ${perDay} searches for today. ${SAVED_STILL_OPEN} Try again tomorrow.` };
  }
  return { ok: true };
}

/** Adds a finished run's tokens to the day's count. Never fails the run: a failed write is logged. */
export async function recordRunTokens(tokens: number, now = Date.now()): Promise<void> {
  if (!(tokens > 0)) return;
  try {
    await store().increment(tokensKey(now), DAY_TTL, Math.round(tokens));
  } catch (err) {
    console.error(`[caps] could not add ${tokens} tokens to today's count: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Today's counts, for tests and the runbook: searches and tokens so far. */
export async function todaysUsage(now = Date.now()): Promise<{ day: string; runs: number; tokens: number }> {
  return {
    day: dayOf(now),
    runs: (await store().get<number>(siteKey(now))) ?? 0,
    tokens: (await store().get<number>(tokensKey(now))) ?? 0,
  };
}
