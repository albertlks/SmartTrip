// Run with: npx tsx agent/test-returns.ts
// No LLM or API calls: runs are driven by a scripted fake LLM on the saved SerpApi fixtures, and saved to a temporary folder.
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { POST } from "../app/api/run/[runId]/trips/[tripId]/return/route";
import { fakeLlm, type FakeTurn } from "./fakeLlm";
import { FAILURE_TTL_SECONDS, getReturnFlights } from "./runReturns";
import { getRun, publicRun, saveRun, updateRun, type SavedRun } from "./runStore";
import { prepareRun, runStream } from "./runService";

// Weather comes from saved Open-Meteo fixtures, so presentTrips makes no network calls.
process.env.SMARTTRIP_WEATHER = "fixture";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

const request = {
  origin: "Honolulu",
  destinations: ["Seattle"],
  destinationsFromIdeas: false,
  departDate: "2026-12-11",
  returnDate: "2026-12-15",
  travelers: 1,
  travelersDefaulted: false,
  budget: 2000,
  preferences: [],
  question: null,
};

/** A finished run on the saved Dec 11-15 fixture: trip t1 is its cheapest flight (which has a return fixture), t2 the 2nd. */
async function fixtureRun(): Promise<SavedRun> {
  process.env.FLIGHT_PROVIDER = "fixture";
  const turns: FakeTurn[] = [
    { calls: [{ name: "recordRequest", args: request }] },
    {
      calls: [
        { name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2026-12-11", returnDate: "2026-12-15" } },
        { name: "searchHotels", args: { destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15" } },
      ],
    },
    {
      calls: [
        {
          name: "presentTrips",
          args: {
            budget: 2000,
            travelers: 1,
            trips: [
              { flightId: "f-1444-01", hotelId: "h002", reason: "Cheapest fare." },
              { flightId: "f-1444-02", hotelId: "h008", reason: "Later start." },
            ],
          },
        },
      ],
    },
    { text: "Done." },
  ];
  const text = await new Response(runStream(await prepareRun({ message: "HNL to SEA Dec 11-15, $2,000" }), { llm: fakeLlm(turns) })).text();
  const runId = (JSON.parse(text.split("\n")[0]) as { runId: string }).runId;
  const run = await getRun(runId);
  if (!run?.trips?.length) throw new Error(`The fixture run has no trips: ${text}`);
  return run;
}

const post = (runId: string, tripId: string) =>
  POST(new Request("http://localhost/x", { method: "POST" }), { params: Promise.resolve({ runId, tripId }) });

async function main() {
  process.env.SMARTTRIP_RUNS_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-returns-"));
  process.env.SMARTTRIP_CACHE_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-cache-"));
  const run = await fixtureRun();
  const t1 = run.trips!.find((t) => t.flight.id === "f-1444-01")!;

  // ---- fixture: mapped, sorted, and saved on the run ----
  const first = await getReturnFlights(run, t1.tripId);
  const options = first && "options" in first ? first.options : [];
  check("the saved return fixture maps into options", options.length === 8, JSON.stringify(first).slice(0, 200));
  check("options are sorted by price, cheapest first", options.every((o, i) => i === 0 || options[i - 1].price <= o.price));
  check(
    "options fly back from the destination on the return date",
    options.every((o) => o.origin === "SEA" && o.destination === "HNL" && o.departDate === "2026-12-15"),
  );
  check("the cheapest return matches the outbound fare", options[0]?.price === t1.flight.price, `${options[0]?.price} vs ${t1.flight.price}`);
  const outboundIds = new Set(run.trips!.map((t) => t.flight.id));
  check("return ids never collide with outbound ids", options.every((o) => !outboundIds.has(o.id)));

  const reloaded = await getRun(run.runId);
  check("the result is saved on the run", Boolean(reloaded?.returns?.[t1.tripId]));

  // A second request must not fetch again: make a fetch impossible (a live flight with no key) and ask again.
  delete process.env.SERPAPI_API_KEY;
  const live = { ...reloaded!, trips: reloaded!.trips!.map((t) => ({ ...t, flight: { ...t.flight, source: "serpapi" as const } })) };
  await saveRun(live);
  const again = await getReturnFlights(live, t1.tripId);
  check("a second request is answered from the saved run, with no search", Boolean(again && "options" in again && again.options.length === 8));

  // ---- failures are readable, 200, and not saved ----
  const t2 = live.trips!.find((t) => t.flight.id === "f-1444-02")!;
  const noKey = await getReturnFlights(live, t2.tripId);
  check(
    "a live flight without a SerpApi key gives a readable reason",
    Boolean(noKey && "error" in noKey && /^Return flight details unavailable: .*SERPAPI_API_KEY/.test(noKey.error)),
    JSON.stringify(noKey),
  );
  check("a failure is not saved on the run", !(await getRun(live.runId))?.returns?.[t2.tripId]);

  // ---- a failure is remembered for 10 minutes (Issue 061) ----
  // With a key set, a retry would now search; within 10 minutes it gets the remembered answer instead.
  process.env.SERPAPI_API_KEY = "test-key-never-sent";
  const fetchBefore = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => {
    fetches++;
    return Response.json({ error: "should not be called" }, { status: 500 });
  }) as typeof fetch;
  const repeated = await getReturnFlights(live, t2.tripId);
  globalThis.fetch = fetchBefore;
  delete process.env.SERPAPI_API_KEY;
  check(
    "repeating a failed lookup within 10 minutes gives the same answer and makes no request",
    fetches === 0 && JSON.stringify(repeated) === JSON.stringify(noKey),
    `${fetches} fetches, ${JSON.stringify(repeated)}`,
  );
  const remembered = (await readdir(process.env.SMARTTRIP_CACHE_DIR!)).find((f) => f.startsWith(`return-failed-${live.runId}-${t2.tripId}`));
  const envelope = remembered ? JSON.parse(await readFile(path.join(process.env.SMARTTRIP_CACHE_DIR!, remembered), "utf8")) : null;
  const minutes = envelope ? (envelope.expiresAt - Date.now()) / 60_000 : 0;
  check(`the failure expires after ${FAILURE_TTL_SECONDS / 60} minutes, so a later retry can work`, minutes > 9.9 && minutes <= 10, String(minutes));
  // The checks below reuse this run and trip with other flight sources, which a real run never does: start afresh.
  process.env.SMARTTRIP_CACHE_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-cache-"));

  const fixtureOnly = { ...live, trips: live.trips!.map((t) => ({ ...t, flight: { ...t.flight, source: "fixture" as const } })), returns: {} };
  const noFixture = await getReturnFlights(fixtureOnly, t2.tripId);
  check(
    "a fixture flight without a saved return fixture says so",
    Boolean(noFixture && "error" in noFixture && /no saved return fixture/.test(noFixture.error)),
    JSON.stringify(noFixture),
  );
  const mock = { ...live, trips: live.trips!.map((t) => ({ ...t, flight: { ...t.flight, source: "mock" as const } })), returns: {} };
  const mockResult = await getReturnFlights(mock, t1.tripId);
  check(
    "sample flights have no return options, and nothing is invented",
    Boolean(mockResult && "error" in mockResult && /only available with live flight search/.test(mockResult.error)),
  );
  check("an unknown trip gives null", (await getReturnFlights(live, "t99")) === null);

  // ---- the route ----
  const ok = await post(live.runId, t1.tripId);
  const okBody = await ok.text();
  check("the route answers 200 with the options", ok.status === 200 && JSON.parse(okBody).options?.length === 8);
  check("no departure token reaches the browser", !/FIXTURE_TOKEN|departureToken|departure_token/.test(okBody));
  const failed = await post(live.runId, t2.tripId);
  check("a failure is still HTTP 200 with { error }", failed.status === 200 && "error" in (await failed.json()));
  check("an unknown trip is 404", (await post(live.runId, "t99")).status === 404);
  check("an unknown run is 404", (await post(crypto.randomUUID(), "t1")).status === 404);
  check("a run id that isn't a UUID is 404", (await post("../secrets", "t1")).status === 404);
  check("the run's public view has no departure tokens", !/FIXTURE_TOKEN|departureToken/.test(JSON.stringify(publicRun(live))));

  // ---- concurrent saves (adversarial review #2) ----
  // 20 runs, each with 3 live trips whose returns all arrive at once, must all be saved. SerpApi is a stub that answers
  // with the saved return fixture, so nothing leaves the machine. (The torn-file bug itself is shown by the 10 saves
  // below, which failed on every try before saves were atomic and queued.)
  const returnFixture = await readFile(path.resolve(import.meta.dirname, "../data/fixtures/serpapi-flights-return-HNL-SEA-2026-12-11-2026-12-15-1.json"), "utf8");
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(returnFixture, { headers: { "content-type": "application/json" } });
  process.env.SERPAPI_API_KEY = "test-key";
  // 60 stubbed lookups at once: more than the daily SerpApi cap (Issue 061), which this test isn't about.
  process.env.CAP_SERPAPI_PER_DAY = "1000";
  const liveTrip = (tripId: string, token: string) => ({ ...t1, tripId, flight: { ...t1.flight, source: "serpapi" as const, departureToken: token } });
  const many: SavedRun[] = Array.from({ length: 20 }, (_, i) => {
    const runId = crypto.randomUUID();
    return { ...live, runId, returns: {}, trips: ["t1", "t2", "t3"].map((id) => liveTrip(id, `token-${i}-${id}`)) };
  });
  await Promise.all(many.map((r) => saveRun(r)));
  // As if the trips were opened after a restart: each save must re-read its run from disk, and two reads could both
  // happen before either save, losing one trip's returns.
  await Promise.all(many.flatMap((r) => r.trips!.map((t) => getReturnFlights(r, t.tripId))));
  globalThis.fetch = realFetch;
  delete process.env.CAP_SERPAPI_PER_DAY;
  const reread = await Promise.all(many.map((r) => getRun(r.runId)));
  const complete = reread.filter((r) => r && Object.keys(r.returns ?? {}).length === 3).length;
  check("20 runs x 3 trips' returns fetched at once all read back complete after a restart", complete === 20, `${complete} of 20 complete`);

  // Two updates at once with nothing in memory both read the file first; each must still see the other's change.
  const pair = many[1];
  await Promise.all(
    ["a", "b"].map((key) => updateRun(pair.runId, (latest) => ({ ...latest, returns: { ...latest.returns, [key]: latest.returns!.t1 } }))),
  );
  const both = Object.keys((await getRun(pair.runId))?.returns ?? {});
  check("two updates at once after a restart both survive", both.includes("a") && both.includes("b"), both.join(", "));

  // Saves of different sizes to one run at once: the file must parse and hold the last one.
  const target = many[0];
  await Promise.all(Array.from({ length: 10 }, (_, i) => saveRun({ ...target, message: "x".repeat(i % 2 ? 5000 : 10) + i })));
  check("10 saves at once leave a readable file holding the last save", (await getRun(target.runId))?.message.endsWith("9") === true);
  const leftovers = (await readdir(process.env.SMARTTRIP_RUNS_DIR!)).filter((f) => f.endsWith(".tmp"));
  check("no temporary files are left in the runs folder", leftovers.length === 0, leftovers.join(", "));

  // A run file that exists but can't be parsed is null, and the log names it.
  const broken = crypto.randomUUID();
  await writeFile(path.join(process.env.SMARTTRIP_RUNS_DIR!, `${broken}.json`), '{"runId": "truncated');
  const logs: string[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => void logs.push(args.join(" "));
  const brokenRun = await getRun(broken);
  const missingRun = await getRun(crypto.randomUUID());
  console.error = consoleError;
  check("an unreadable run file gives null", brokenRun === null);
  check("an unreadable run file is logged by name", logs.length === 1 && logs[0].includes(`could not read run ${broken}:`), logs.join(" | "));
  check("a missing run file gives null without a log line", missingRun === null && logs.length === 1);

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll return-flight checks passed");
  process.exit(failures ? 1 : 0);
}

main();
