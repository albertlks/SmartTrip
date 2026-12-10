// Run with: npx tsx mcp-server/test-serpapi.ts
// Never calls SerpApi: fetch is replaced by a stub and the cache lives in a temporary folder.
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createServer } from "./createServer";
import { newRunContext } from "./lib/runContext";
import { findFlights, isRedEye, mapPriceInsights, mapSerpApi } from "./lib/flightProviders";
import { findReturnFlights } from "./lib/returnFlights";
import { cacheKey, dailyUsage, monthlyUsage, serpapiSearch } from "./lib/serpapi";

// Weather comes from saved Open-Meteo fixtures, so presentTrips makes no network calls.
process.env.SMARTTRIP_WEATHER = "fixture";

const KEY = "test-key-5f3a9c";
const FIXTURE = path.resolve(import.meta.dirname, "../data/fixtures/serpapi-flights-HNL-SEA-2026-10-21-2026-10-27.json");

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `\n      ${detail}` : ""}`);
}

/** Runs fn and returns its error message, or "" if it didn't throw. */
async function errorOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// ---- fetch stub ----
let fetchCalls = 0;
let reply: () => Response | Promise<Response> = () => Response.json({ ok: true });
globalThis.fetch = async () => {
  fetchCalls++;
  return reply();
};

async function freshCache() {
  process.env.SMARTTRIP_CACHE_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-serpapi-"));
  return process.env.SMARTTRIP_CACHE_DIR;
}
process.env.SERPAPI_API_KEY = KEY;
const params = (q: string) => ({ q, currency: "USD" });

// ---- cache ----
const dir = await freshCache();
let ctx = newRunContext();
const first = await serpapiSearch("google_hotels", params("hotels in Seattle"), ctx);
const second = await serpapiSearch("google_hotels", params("hotels in Seattle"), ctx);
check("first call is a miss, the same call again is a hit (1 fetch)", first.cache === "miss" && second.cache === "hit" && fetchCalls === 1);
check("a hit keeps the original fetchedAt", second.fetchedAt === first.fetchedAt);
check("a hit doesn't count against the run", ctx.serpapiCalls === 1);

await serpapiSearch("google_hotels", params("hotels in Portland"), ctx);
check("different parameters are a miss", fetchCalls === 2);
check(
  "cache key ignores api_key and parameter order",
  cacheKey("e", { a: "1", b: "2" }) === cacheKey("e", { b: "2", a: "1", api_key: "x" }) &&
    cacheKey("e", { a: "1" }) !== cacheKey("other", { a: "1" }),
);

const [cacheFile] = (await readdir(dir)).filter((f) => f.startsWith("google_hotels-"));
// Stored with its expiry since Issue 058: { $storage, expiresAt, value }.
const envelope = JSON.parse(await readFile(path.join(dir, cacheFile), "utf8"));
const entry = envelope.value;
check("a cache entry expires after 24 hours in storage too", envelope.$storage === 1 && Math.abs(envelope.expiresAt - (entry.fetchedAt + 24 * 60 * 60 * 1000)) < 5_000, JSON.stringify({ ...envelope, value: "…" }));
await writeFile(path.join(dir, cacheFile), JSON.stringify({ ...entry, fetchedAt: Date.now() - 25 * 60 * 60 * 1000 }));
const callsBefore = fetchCalls;
const expired = await serpapiSearch("google_hotels", { ...entry.params }, ctx);
check("an entry older than 24h is fetched again", expired.cache === "miss" && fetchCalls === callsBefore + 1);

const saved = await Promise.all((await readdir(dir)).map((f) => readFile(path.join(dir, f), "utf8")));
check("the key is never written to the cache folder", saved.every((text) => !text.includes(KEY)));
check("cache writes leave no temporary files", (await readdir(dir)).every((f) => !f.endsWith(".tmp")));

// ---- monthly counter ----
const usage = await monthlyUsage();
const month = new Date().toISOString().slice(0, 7);
check("the counter has this month's live calls (3)", usage.month === month && usage.calls === 3, JSON.stringify(usage));
check("each month has its own counter, so a new month starts at 0", (await readdir(dir)).includes(`serpapi-usage-${month}.json`), (await readdir(dir)).join(", "));
// A counter left from before Issue 058 is ignored: it only ever held a past month.
await writeFile(path.join(dir, "usage.json"), JSON.stringify({ month: "2020-01", calls: 99 }));
await serpapiSearch("google_hotels", params("hotels in Eugene"), ctx);
const reset = await monthlyUsage();
check("an old usage.json doesn't change this month's count", reset.calls === 4, JSON.stringify(reset));

// Parallel calls must not lose counts.
await Promise.all(["a", "b", "c", "d"].map((q) => serpapiSearch("google_maps", params(q), newRunContext())));
const parallel = await monthlyUsage();
check("4 parallel live calls add 4 to the counter", parallel.calls === 8, JSON.stringify(parallel));

// Identical searches at the same time share one fetch and one count.
const fetchesBefore = fetchCalls;
const twinCtx = newRunContext();
const twins = await Promise.all([1, 2, 3].map(() => serpapiSearch("google_maps", params("same place"), twinCtx)));
check(
  "3 identical searches at once make 1 fetch, count once, and all get the response",
  fetchCalls === fetchesBefore + 1 && (await monthlyUsage()).calls === 9 && twinCtx.serpapiCalls === 1 &&
    twins.every((t) => JSON.stringify(t.response) === JSON.stringify(twins[0].response)),
  `fetches ${fetchCalls - fetchesBefore}, run calls ${twinCtx.serpapiCalls}`,
);

// ---- failed disk writes never stop live search ----
// A cache folder under a regular file can't be created (ENOTDIR), so both the counter and the cache write fail.
const logs: string[] = [];
const consoleError = console.error;
console.error = (...args: unknown[]) => void logs.push(args.join(" "));
const blocker = path.join(await freshCache(), "not-a-folder");
await writeFile(blocker, "");
process.env.SMARTTRIP_CACHE_DIR = path.join(blocker, "cache");
let unwritable: Awaited<ReturnType<typeof serpapiSearch>> | null = null;
const unwritableError = await errorOf(async () => {
  unwritable = await serpapiSearch("google_flights", params("unwritable"), newRunContext());
});
console.error = consoleError;
check("a search whose counter and cache writes fail still returns the response", !unwritableError && unwritable !== null, unwritableError);
check(
  "the failed writes are logged, without the key",
  logs.some((l) => /could not update the monthly usage counter/.test(l)) &&
    logs.some((l) => /could not save google_flights to the cache/.test(l)) &&
    logs.some((l) => /this month \?/.test(l)) &&
    logs.every((l) => !l.includes(KEY)),
  logs.join("\n      "),
);

await freshCache();
await serpapiSearch("google_flights", params("after failure 1"), newRunContext());
await serpapiSearch("google_flights", params("after failure 2"), newRunContext());
const recovered = await monthlyUsage();
check("later searches still work and are counted after a failed write", recovered.calls === 2, JSON.stringify(recovered));

// ---- per-run cap ----
await freshCache();
ctx = { ...newRunContext(), maxSerpapiCalls: 2 };
await serpapiSearch("google_flights", params("1"), ctx);
await serpapiSearch("google_flights", params("2"), ctx);
const beforeCap = fetchCalls;
const capError = await errorOf(() => serpapiSearch("google_flights", params("3"), ctx));
check("the call after the cap fails without calling SerpApi", /call limit for this run reached \(2\)/.test(capError) && fetchCalls === beforeCap, capError);
const afterCap = await serpapiSearch("google_flights", params("1"), ctx);
check("cached searches still work after the cap", afterCap.cache === "hit");

// ---- failures: readable, scrubbed, never retried ----
await freshCache();
ctx = newRunContext();
reply = () => Response.json({ error: "Your account has run out of searches." }, { status: 429 });
let before = fetchCalls;
const quota = await errorOf(() => serpapiSearch("google_flights", params("quota"), ctx));
check("HTTP 429 gives the quota message and is not retried", /quota is used up/.test(quota) && fetchCalls === before + 1, quota);

reply = () => Response.json({ error: `Invalid API key ${KEY}` }, { status: 401 });
const invalid = await errorOf(() => serpapiSearch("google_flights", params("bad key"), ctx));
check("an error that echoes the key is scrubbed", /looks invalid/.test(invalid) && !invalid.includes(KEY) && invalid.includes("REDACTED"), invalid);

reply = () => {
  throw new TypeError("fetch failed");
};
const network = await errorOf(() => serpapiSearch("google_flights", params("offline"), ctx));
check("a network failure gives a readable message", /Could not reach SerpApi/.test(network), network);
check("failed calls are not cached", (await readdir(process.env.SMARTTRIP_CACHE_DIR!)).every((f) => /^serpapi-(usage|day)-/.test(f)));

process.env.SERPAPI_API_KEY = "";
before = fetchCalls;
const noKey = await errorOf(() => serpapiSearch("google_flights", params("no key"), ctx));
check("no key: clear error and no request", /SERPAPI_API_KEY is not set/.test(noKey) && fetchCalls === before, noKey);
process.env.SERPAPI_API_KEY = KEY;

// ---- the monthly limit (Issue 059) ----
await freshCache();
reply = () => Response.json({ ok: true });
process.env.SERPAPI_MONTHLY_LIMIT = "2";
ctx = newRunContext();
await serpapiSearch("google_flights", params("month 1"), ctx);
await serpapiSearch("google_flights", params("month 2"), ctx);
before = fetchCalls;
const overMonth = await errorOf(() => serpapiSearch("google_flights", params("month 3"), ctx));
check(
  "past the monthly limit a search is refused before any request, and doesn't count against the run",
  /This month's limit of 2 live searches is reached/.test(overMonth) && fetchCalls === before && ctx.serpapiCalls === 2,
  `${overMonth} | fetches ${fetchCalls - before}, run ${ctx.serpapiCalls}`,
);
check("cached searches still work past the monthly limit", (await serpapiSearch("google_flights", params("month 1"), ctx)).cache === "hit");
await freshCache();
process.env.SERPAPI_MONTHLY_LIMIT = "3";
before = fetchCalls;
const racing = await Promise.allSettled(["r1", "r2", "r3", "r4", "r5"].map((q) => serpapiSearch("google_flights", params(q), newRunContext())));
check(
  "5 different searches at once with a limit of 3: exactly 3 requests, 2 refused",
  fetchCalls === before + 3 && racing.filter((r) => r.status === "rejected").length === 2,
  `fetches ${fetchCalls - before}`,
);
process.env.SERPAPI_MONTHLY_LIMIT = "lots";
check("a monthly limit that isn't a number is a clear error", /SERPAPI_MONTHLY_LIMIT must be a whole number above 0, not "lots"/.test(await errorOf(() => serpapiSearch("google_flights", params("x"), newRunContext()))));
delete process.env.SERPAPI_MONTHLY_LIMIT;

// ---- the daily cap (Issue 061) ----
await freshCache();
process.env.CAP_SERPAPI_PER_DAY = "2";
ctx = newRunContext();
await serpapiSearch("google_flights", params("day 1"), ctx);
await serpapiSearch("google_flights", params("day 2"), ctx);
before = fetchCalls;
const overDay = await errorOf(() => serpapiSearch("google_flights", params("day 3"), ctx));
const monthAfterDay = await monthlyUsage();
check(
  "past the daily cap a search is refused before any request, without using a monthly slot",
  /Demo limit reached: today's 2 live flight and hotel searches are used up/.test(overDay) && fetchCalls === before && ctx.serpapiCalls === 2 && monthAfterDay.calls === 2,
  `${overDay} | month ${monthAfterDay.calls}`,
);
check("today's counter is readable without spending", (await dailyUsage()).calls === 3 && (await dailyUsage()).day === new Date().toISOString().slice(0, 10));
check("cached searches still work past the daily cap", (await serpapiSearch("google_flights", params("day 1"), ctx)).cache === "hit");
delete process.env.CAP_SERPAPI_PER_DAY;

// ---- the run's deadline (Issue 059) ----
await freshCache();
const late = new AbortController();
late.abort();
before = fetchCalls;
const lateError = await errorOf(() => serpapiSearch("google_flights", params("too late"), { ...newRunContext(), signal: late.signal }));
check("after the run's deadline no new search is made", /ran out of time/.test(lateError) && fetchCalls === before, lateError);
const slow = new AbortController();
// A SerpApi that never answers, but stops when its request is aborted (the real fetch does).
const stub = globalThis.fetch;
globalThis.fetch = ((_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as typeof fetch;
setTimeout(() => slow.abort(), 20);
const cutOff = await errorOf(() => serpapiSearch("google_flights", params("slow"), { ...newRunContext(), signal: slow.signal }));
globalThis.fetch = stub;
check("a search in flight when the deadline passes stops waiting, with a readable error", /ran out of time while waiting for SerpApi/.test(cutOff), cutOff);
reply = () => Response.json({ ok: true });

// ---- searchFlights in serpapi mode goes through the helper ----
await freshCache();
process.env.FLIGHT_PROVIDER = "serpapi";
const fixture = JSON.parse(await readFile(FIXTURE, "utf8"));
reply = () => Response.json(fixture);
const server = createServer(newRunContext());
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: "smarttrip-test", version: "0.2.0" });
await client.connect(clientSide);
const search = { origin: "HNL", destination: "SEA", departDate: "2026-12-11", returnDate: "2026-12-15" };
before = fetchCalls;
const live = await client.callTool({ name: "searchFlights", arguments: search });
const again = await client.callTool({ name: "searchFlights", arguments: search });
const text = (r: typeof live) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("");
const data = JSON.parse(text(live));
check(
  "searchFlights (serpapi) maps the stubbed response and caches it (1 fetch for 2 calls)",
  !live.isError && data.source === "serpapi" && data.count > 0 && text(again) === text(live) && fetchCalls === before + 1,
  text(live).slice(0, 200),
);
await client.close();
await server.close();

// ---- full flight records stay on the server, with unique ids per search ----
process.env.FLIGHT_PROVIDER = "fixture";
const recordsCtx = newRunContext();
const fixtureSearch = { origin: "HNL", destination: "SEA", departDate: "2026-10-21", returnDate: "2026-10-27" };
const first8 = await findFlights(fixtureSearch.origin, fixtureSearch.destination, fixtureSearch.departDate, fixtureSearch.returnDate, recordsCtx);
const lax = first8.results.find((r) => r.layovers.length === 1);
check(
  "the fixture's 1-stop option has both segments and a 126-minute LAX layover",
  lax?.layovers[0].airport === "LAX" && lax.layovers[0].minutes === 126 && lax.segments.length === 2 &&
    lax.segments.map((g) => `${g.from}-${g.to}`).join() === "HNL-LAX,LAX-SEA",
  JSON.stringify(lax),
);
const overnight = first8.results.find((r) => r.departTime === "22:40");
check(
  "dates come from the segment times, and the 22:40 overnight is a red-eye landing 2026-10-22",
  first8.results.every((r) => r.departDate === "2026-10-21") && overnight?.arriveDate === "2026-10-22" && overnight.redEye,
  JSON.stringify(overnight),
);
check(
  "a 07:00 departure landing after midnight is not a red-eye; a 04:30 one is",
  isRedEye("07:00", "2026-10-21", "2026-10-22") === false && isRedEye("04:30", "2026-10-21", "2026-10-22"),
);
check("the fixture's 13 options are cut to the 8 cheapest", first8.results.length === 8);
const again8 = mapSerpApi(fixture, fixtureSearch, "fixture");
const other8 = mapSerpApi(fixture, { ...fixtureSearch, destination: "PDX" }, "fixture");
check("the same search gives the same ids", again8.map((r) => r.id).join() === first8.results.map((r) => r.id).join());
check(
  "two different searches in one run never share an id",
  other8.every((r) => !first8.results.some((f) => f.id === r.id)),
  `${first8.results[0].id} vs ${other8[0].id}`,
);

const storeServer = createServer(recordsCtx);
const [storeClientSide, storeServerSide] = InMemoryTransport.createLinkedPair();
await storeServer.connect(storeServerSide);
const storeClient = new Client({ name: "smarttrip-test", version: "0.2.0" });
await storeClient.connect(storeClientSide);
const stored = await storeClient.callTool({ name: "searchFlights", arguments: fixtureSearch });
const storedIds = JSON.parse(text(stored)).results.map((r: { id: string }) => r.id) as string[];
check(
  "searchFlights saves each full record in the run context under its id",
  storedIds.length > 0 && storedIds.every((id) => recordsCtx.results.get(id)?.kind === "flight" && "segments" in recordsCtx.results.get(id)!),
);
check("the model's view leaves out segments and tokens", !text(stored).includes("segments") && !text(stored).includes("departureToken"));
await storeClient.close();
await storeServer.close();

// ---- price insights: Google's verdict on fares for the search, kept as is or not at all ----
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const octInsights = { lowestPrice: 617, level: "typical", typicalRange: [300, 630] };
const oct = mapSerpApi(fixture, fixtureSearch, "fixture");
check("the Oct 21-27 fixture's insights are kept exactly", oct.every((r) => same(r.priceInsights, octInsights)), JSON.stringify(oct[0].priceInsights));
const decFixture = JSON.parse(await readFile(path.resolve(import.meta.dirname, "../data/fixtures/serpapi-flights-HNL-SEA-2026-12-11-2026-12-15.json"), "utf8"));
const dec = mapSerpApi(decFixture, { ...fixtureSearch, departDate: "2026-12-11", returnDate: "2026-12-15" }, "fixture");
check(
  "the Dec 11-15 fixture's insights are kept exactly, the same on every flight",
  dec.every((r) => same(r.priceInsights, { lowestPrice: 421, level: "typical", typicalRange: [320, 580] })),
  JSON.stringify(dec[0].priceInsights),
);
const { price_insights: _dropped, ...withoutBlock } = fixture;
check("a response without price_insights gives no field", mapSerpApi(withoutBlock, fixtureSearch, "fixture").every((r) => r.priceInsights === undefined));
check(
  '"low" and "high" are kept',
  mapPriceInsights({ price_level: "low" })?.level === "low" && mapPriceInsights({ price_level: "high" })?.level === "high",
);
check(
  "anything unexpected is left out, never guessed",
  mapPriceInsights({ price_level: "cheap" }) === undefined &&
    mapPriceInsights({ typical_price_range: [300] }) === undefined &&
    mapPriceInsights({ typical_price_range: ["300", "630"] }) === undefined &&
    mapPriceInsights({ typical_price_range: [630, 300] }) === undefined &&
    mapPriceInsights({ lowest_price: "617" }) === undefined &&
    same(mapPriceInsights({ lowest_price: 617, price_level: "unknown" }), { lowestPrice: 617 }),
);
process.env.FLIGHT_PROVIDER = "mock";
const sample = await findFlights("HNL", "SEA", "2026-12-11", "2026-12-15", newRunContext());
check("sample flights have no insights", sample.results.every((r) => r.priceInsights === undefined));

const toolView = JSON.parse(text(stored));
check(
  "searchFlights lists the insights once for the search, not on each flight",
  same(toolView.priceInsights, octInsights) && toolView.results.every((r: object) => !("priceInsights" in r)),
  JSON.stringify(toolView.priceInsights),
);

// Return options come from another search (this outbound paired with each return), so they never carry insights.
await freshCache();
reply = () => Response.json(fixture);
const outbound = { ...oct[0], source: "serpapi" as const, departureToken: "token" };
const returns = await findReturnFlights(outbound, fixtureSearch.returnDate, newRunContext());
check("return options never carry insights", returns.options.length > 0 && returns.options.every((o) => !("priceInsights" in o)));

console.log(failures ? `\n${failures} check(s) failed` : "\nAll SerpApi helper checks passed");
process.exit(failures ? 1 : 0);
