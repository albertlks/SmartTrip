import { createHash } from "node:crypto";
import { capSerpapiPerDay, serpapiMonthlyLimit } from "./limits";
import { demoOffline } from "./providers";
import { ToolFailure } from "./results";
import type { RunContext } from "./runContext";
import { storageFor } from "./storage";

// Every SerpApi call goes through serpapiSearch: the free plan allows 250 searches a month,
// so each one is cached for a day, capped per run, counted per month, and never retried.

export class SerpApiError extends ToolFailure {}

export type SerpApiResult<T> = {
  response: T;
  cache: "hit" | "miss";
  /** When the response was fetched from SerpApi (ms since epoch); older than now for a cache hit. */
  fetchedAt: number;
};

type CacheEntry = { fetchedAt: number; engine: string; params: Record<string, string>; response: unknown };
export type Usage = { month: string; calls: number };

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Each month's counter outlives its month, so the last count can still be read for a while. */
const USAGE_TTL_SECONDS = 62 * 24 * 60 * 60;

// The cache and the counter live in the "cache" storage area (data/cache locally, or SMARTTRIP_CACHE_DIR).
const store = () => storageFor("cache");

const log = (message: string) => console.error(`[serpapi] ${message}`);

/** Same engine and parameters give the same key; api_key is never part of it. */
export function cacheKey(engine: string, params: Record<string, string>): string {
  const query = Object.keys(params)
    .filter((k) => k !== "api_key")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return createHash("sha1").update(`${engine}?${query}`).digest("hex").slice(0, 16);
}

/** The storage key of a search: also its file name in data/cache, as before Issue 058. */
const entryKey = (engine: string, params: Record<string, string>) => `${engine}-${cacheKey(engine, params)}`;

const fresh = (entry: CacheEntry | null) =>
  entry && typeof entry.fetchedAt === "number" && Date.now() - entry.fetchedAt < CACHE_TTL_MS ? entry : null;

/** A cached entry within the 24h window, or null. A storage error reads as a miss. */
const readEntry = (key: string) =>
  store()
    .get<CacheEntry>(key)
    .then(fresh)
    .catch(() => null);

/** When a search's cached response was fetched (ms), if it is still within the 24h window; null otherwise. Costs nothing. */
export async function cachedAt(engine: string, params: Record<string, string>): Promise<number | null> {
  return (await readEntry(entryKey(engine, params)))?.fetchedAt ?? null;
}

function age(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const thisMonth = () => new Date().toISOString().slice(0, 7);
const usageKey = (month: string) => `serpapi-usage-${month}`;

/** Live SerpApi calls counted this month (UTC), from storage. Never spends a search. */
export async function monthlyUsage(): Promise<Usage> {
  const month = thisMonth();
  return { month, calls: (await store().get<number>(usageKey(month))) ?? 0 };
}

/**
 * Reserves one live call on this month's counter (a new key each month, so it starts over by itself) before the
 * search is made, so parallel searches can't overshoot the limit. Returns the count with this call, or null when the
 * counter could not be saved: then the failure is logged and the search goes ahead (an unreachable counter must not
 * stop live search; the SerpApi plan's own quota is the backstop).
 */
async function countCall(): Promise<Usage | null> {
  const month = thisMonth();
  try {
    return { month, calls: await store().increment(usageKey(month), USAGE_TTL_SECONDS) };
  } catch (err) {
    log(`could not update the monthly usage counter (${errorText(err)}); this search is not counted`);
    return null;
  }
}

const today = () => new Date().toISOString().slice(0, 10);
const dayKey = (day: string) => `serpapi-day-${day}`;
const DAY_TTL_SECONDS = 2 * 24 * 60 * 60;

/** Live SerpApi calls counted today (UTC), from storage. Never spends a search. */
export async function dailyUsage(): Promise<{ day: string; calls: number }> {
  const day = today();
  return { day, calls: (await store().get<number>(dayKey(day))) ?? 0 };
}

/** Reserves one live call on today's counter (Issue 061), like countCall for the month; null if it can't be saved. */
async function countDay(): Promise<number | null> {
  try {
    return await store().increment(dayKey(today()), DAY_TTL_SECONDS);
  } catch (err) {
    log(`could not update the daily usage counter (${errorText(err)}); this search is not counted for today`);
    return null;
  }
}

// Identical searches made at the same time share one fetch (and one count): the second waits for the first.
const inFlight = new Map<string, Promise<SerpApiResult<unknown>>>();

/**
 * One SerpApi search, from the 24h cache when possible. A live call counts against the run's cap
 * (ctx.maxSerpapiCalls) and the monthly counter. Throws SerpApiError with a readable message on any failure.
 */
export async function serpapiSearch<T>(
  engine: string,
  params: Record<string, string>,
  ctx: RunContext,
): Promise<SerpApiResult<T>> {
  const key = entryKey(engine, params);
  const cached = await readEntry(key);
  if (cached) {
    log(`${engine} hit, cached ${age(Date.now() - cached.fetchedAt)} ago`);
    return { response: cached.response as T, cache: "hit", fetchedAt: cached.fetchedAt };
  }
  const shared = inFlight.get(key);
  if (shared) {
    log(`${engine} miss, sharing the identical search already in flight`);
    return shared as Promise<SerpApiResult<T>>;
  }
  const fetching = fetchLive<T>(engine, params, key, ctx);
  inFlight.set(key, fetching);
  const done = () => {
    if (inFlight.get(key) === fetching) inFlight.delete(key);
  };
  fetching.then(done, done);
  return fetching;
}

async function fetchLive<T>(engine: string, params: Record<string, string>, key: string, ctx: RunContext): Promise<SerpApiResult<T>> {
  // Cache hits above are still served: they cost nothing.
  if (demoOffline()) {
    throw new SerpApiError("Live search is off for this demo (DEMO_FALLBACK=offline); only saved results can be shown.");
  }
  const apiKey = process.env.SERPAPI_API_KEY?.trim();
  if (!apiKey) {
    throw new SerpApiError(
      "A provider is set to serpapi but SERPAPI_API_KEY is not set. Add it to .env.local, or use the fixture provider.",
    );
  }
  if (ctx.signal?.aborted) {
    throw new SerpApiError("This search ran out of time, so no new searches are made. Present what you have.");
  }
  if (ctx.serpapiCalls >= ctx.maxSerpapiCalls) {
    throw new SerpApiError(
      `SerpApi call limit for this run reached (${ctx.maxSerpapiCalls}). ` +
        "Searches already made in the last day still work; reuse one, or present what you have.",
    );
  }
  // Counted before the request so parallel calls can't overshoot the cap.
  ctx.serpapiCalls++;
  // The day's cap first (the narrower one), so a busy day doesn't also use up the month's slots once it is refused.
  const perDay = capSerpapiPerDay();
  const todayCalls = await countDay();
  if (todayCalls !== null && todayCalls > perDay) {
    ctx.serpapiCalls--;
    log(`${engine} refused: daily cap of ${perDay} live searches reached`);
    throw new SerpApiError(
      `Demo limit reached: today's ${perDay} live flight and hotel searches are used up, so no new search was made. ` +
        "Searches already made in the last day still work; reuse one, or present what you have.",
    );
  }
  const limit = serpapiMonthlyLimit();
  const usage = await countCall();
  // A reserved call over the limit is refused before any request: the counter may pass the limit, the plan never does.
  if (usage && usage.calls > limit) {
    ctx.serpapiCalls--;
    log(`${engine} refused: monthly limit of ${limit} live searches reached`);
    throw new SerpApiError(
      `This month's limit of ${limit} live searches is reached, so no new search was made. ` +
        "Searches already made in the last day still work; reuse one, or present what you have.",
    );
  }
  log(
    `${engine} miss, calling SerpApi (run ${ctx.serpapiCalls}/${ctx.maxSerpapiCalls}, today ${todayCalls ?? "?"}/${perDay}, ` +
      `this month ${usage?.calls ?? "?"}/${limit})`,
  );

  const url = new URL("https://serpapi.com/search");
  url.search = new URLSearchParams({ engine, ...params, api_key: apiKey }).toString();
  const scrub = (s: string) => s.split(apiKey).join("REDACTED");

  // No retries and no fallback to mock data: every live call spends quota.
  let res: Response;
  try {
    const timeout = AbortSignal.timeout(30_000);
    res = await fetch(url, { signal: ctx.signal ? AbortSignal.any([timeout, ctx.signal]) : timeout });
  } catch (err) {
    if (ctx.signal?.aborted) throw new SerpApiError("This search ran out of time while waiting for SerpApi. Present what you have.");
    throw new SerpApiError(
      `Could not reach SerpApi (${scrub(err instanceof Error ? err.message : String(err))}). ` +
        "Check the network, or use the fixture provider.",
    );
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok || body.error) {
    const detail = scrub(body.error ?? `HTTP ${res.status}`);
    const hint =
      res.status === 401
        ? "SERPAPI_API_KEY looks invalid."
        : res.status === 429
          ? "The SerpApi search quota is used up."
          : "SerpApi returned an error.";
    throw new SerpApiError(`${hint} (${detail}) Use the fixture provider for the demo.`);
  }

  // The search is already paid for, so a failed cache write is logged and the response still returned.
  const entry: CacheEntry = { fetchedAt: Date.now(), engine, params, response: body };
  try {
    await store().set(key, entry, CACHE_TTL_MS / 1000);
  } catch (err) {
    log(`could not save ${engine} to the cache (${errorText(err)}); the next identical search will call SerpApi again`);
  }
  return { response: body as T, cache: "miss", fetchedAt: entry.fetchedAt };
}
