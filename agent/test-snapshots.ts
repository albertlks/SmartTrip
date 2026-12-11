// Run with: npx tsx agent/test-snapshots.ts
// Saved suggested trips (Issue 064). No LLM or API calls: captures use a scripted LLM and saved Seattle searches,
// runs are kept in memory, and snapshots go to a temporary folder.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fakeLlm, type FakeTurn } from "./fakeLlm";
import { loadIdeas, type Idea } from "./ideas";
import { prepareRun } from "./runService";
import { deleteRun, getRun, saveRun, updateRun, type SavedRun } from "./runStore";
import { buildSnapshot, captureSnapshot, dateRange, defaultIdeas, secretsIn, snapshotMessage, writeSnapshot } from "./snapshots";
import { isSnapshot, reloadSnapshots, SNAPSHOT_RETURNS, type Snapshot } from "./snapshotStore";
import { findFlights } from "../mcp-server/lib/flightProviders";
import { findHotels } from "../mcp-server/lib/hotelProviders";
import { newRunContext } from "../mcp-server/lib/runContext";
import { POST as returnPost } from "../app/api/run/[runId]/trips/[tripId]/return/route";

process.env.SMARTTRIP_STORAGE = "memory";
process.env.SMARTTRIP_WEATHER = "fixture";
process.env.FLIGHT_PROVIDER = "fixture";
process.env.HOTEL_PROVIDER = "fixture";
// A code is set, so anything that would need one is refused (development otherwise leaves live search open).
process.env.SMARTTRIP_ACCESS_CODE = "snapshot-test-code";
process.env.SMARTTRIP_SESSION_SECRET = "0123456789abcdef0123456789abcdef-snapshots";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}
const errorOf = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
};

async function main() {
  const ideas = loadIdeas();
  const card = (code: string) => ideas.find((i) => i.airport === code)!;

  // ---- dates four weeks out, and which cards ----
  const cun = snapshotMessage(card("CUN"), "2026-12-10");
  check(
    "a card's vague dates become concrete ones 4 weeks out, from Honolulu, keeping the rest",
    cun.message === "2 of us from Honolulu to Cancún, 6 nights, Jan 7 to Jan 13, 2027, about $3,000 total." && cun.departDate === "2027-01-07" && cun.returnDate === "2027-01-13",
    cun.message,
  );
  check("\"next month\" is replaced too", snapshotMessage(card("LAX"), "2026-12-10").message === "2 of us from Honolulu to Los Angeles, 4 nights, Jan 7 to Jan 11, 2027, about $1,800 total.");
  check("every card's sentence can be given dates", ideas.every((i) => !/\{origin\}|nights in|next month/.test(snapshotMessage(i, "2026-12-10").message)));
  check("a trip across New Year names both years", dateRange("2026-12-29", "2027-01-04") === "Dec 29, 2026 to Jan 4, 2027");
  const picked = defaultIdeas(ideas, "2026-12-10");
  check(
    "in December: the cards on the landing page that are in season in January (New York is left out, with why)",
    picked.chosen.map((i) => i.airport).join(",") === "CUN,SAN,PHX,SLC,LAX" &&
      picked.skipped.length === 1 && picked.skipped[0].idea.airport === "JFK" && /not in season in Jan/.test(picked.skipped[0].reason),
    JSON.stringify([picked.chosen.map((i) => i.airport), picked.skipped.map((s) => s.reason)]),
  );

  // ---- what would make a snapshot unsafe ----
  check("a clean snapshot has nothing to hide", secretsIn('{"trips":[{"price":420}]}', ["sk-secret-value"]).length === 0);
  check(
    "tokens, api_key, SerpApi URLs and keys from the environment are all caught",
    secretsIn('{"departure_token":"x","bookingToken":"y","url":"https://serpapi.com/search?api_key=abc","k":"sk-secret-value"}', ["sk-secret-value"]).length === 5,
  );

  // ---- capturing one card, with saved Seattle searches ----
  const flights = (await findFlights("HNL", "SEA", "2026-12-11", "2026-12-15", newRunContext())).results;
  const hotels = (await findHotels({ destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15", travelers: 2, sort: "price" }, newRunContext())).results;
  const seattle: Idea = { ...card("SEA"), prompt: "2 of us from {origin} to Seattle, 4 nights in mid-December, about $3,000 total." };
  const today = "2026-11-13"; // 4 weeks before Dec 11, the saved searches' dates
  const request = {
    origin: "Honolulu", destinations: ["Seattle"], destinationsFromIdeas: false, departDate: "2026-12-11", returnDate: "2026-12-15",
    travelers: 2, travelersDefaulted: false, budget: 3000, preferences: [], question: null,
  };
  const planTurns: FakeTurn[] = [
    { calls: [{ name: "recordRequest", args: request }] },
    {
      calls: [
        { name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2026-12-11", returnDate: "2026-12-15" } },
        { name: "searchHotels", args: { destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15", travelers: 2 } },
      ],
    },
    {
      calls: [
        {
          name: "presentTrips",
          args: {
            budget: 3000,
            travelers: 2,
            trips: [
              { flightId: flights[0].id, hotelId: hotels[0].id, reason: "Cheapest flight and hotel." },
              { flightId: flights[1].id, hotelId: hotels[1].id, reason: "A different flight time." },
            ],
          },
        },
      ],
    },
    { text: "Two trips for your Seattle visit." },
  ];
  const captured = await captureSnapshot(seattle, { today, llm: fakeLlm(planTurns), now: () => new Date("2026-11-13T20:00:00Z") });
  if (!captured.ok) throw new Error(`capture failed: ${captured.error}`);
  const snap = captured.snapshot;
  check(
    "a capture records the card, when, from where, the sentence searched and the dates",
    snap.snapshot.idea === "SEA" && snap.snapshot.capturedAt === "2026-11-13T20:00:00.000Z" && snap.snapshot.origin === "HNL" &&
      snap.snapshot.message === "2 of us from Honolulu to Seattle, 4 nights, Dec 11 to Dec 15, 2026, about $3,000 total." &&
      snap.snapshot.departDate === "2026-12-11" && snap.snapshot.returnDate === "2026-12-15",
    JSON.stringify(snap.snapshot),
  );
  const best = snap.run.trips?.[0];
  check("the run is finished with its trips, and the best match's return flights are saved with it", snap.run.status === "done" && snap.run.trips?.length === 2 && captured.returnsSaved && (snap.run.returns?.[best!.tripId]?.options.length ?? 0) > 0);
  const json = JSON.stringify(snap);
  check(
    "the snapshot has no conversation, no stored results and no tokens",
    !("messages" in snap.run) && !("results" in snap.run) && secretsIn(json).length === 0,
    secretsIn(json).join(", "),
  );

  // Tokens in a tool result are removed from the trace too (publicRun removes them only from the trips).
  const withToken = { ...(await getRun(snap.run.runId))! };
  withToken.trace = [{ step: 1, name: "searchFlights", args: "{}", isError: false, result: JSON.stringify({ results: [{ id: "f1", departureToken: "tok", price: 1 }] }), ms: 1 }];
  const scrubbed = buildSnapshot(withToken, seattle, { message: "m", departDate: "d", returnDate: "r", capturedAt: "c" });
  check("tokens inside a step's result are removed", scrubbed.run.trace[0].result === '{"results":[{"id":"f1","price":1}]}', scrubbed.run.trace[0].result);

  const refused = await captureSnapshot(seattle, { today, llm: fakeLlm(planTurns), secrets: ["about $3,000 total"] });
  check("a capture that would publish a key from the environment is not saved", !refused.ok && /would publish a key from the environment/.test(refused.error), JSON.stringify(refused));
  const asks = await captureSnapshot(seattle, {
    today,
    llm: fakeLlm([{ calls: [{ name: "recordRequest", args: { ...request, budget: null, question: "What's your budget?" } }] }, { text: "What's your budget?" }]),
  });
  check("a run that ends with a question is not saved, and says why", !asks.ok && /asked a question: What's your budget\?/.test(asks.error), JSON.stringify(asks));

  // ---- served read-only from the files ----
  const dir = await mkdtemp(path.join(tmpdir(), "smarttrip-snapshots-"));
  process.env.SMARTTRIP_SNAPSHOTS_DIR = dir;
  const file = await writeSnapshot(snap);
  check("the file is data/snapshots/<airport>.json, readable JSON", path.basename(file) === "SEA.json" && (JSON.parse(await readFile(file, "utf8")) as Snapshot).run.runId === snap.run.runId);
  await writeFile(path.join(dir, "broken.json"), "{ not json");
  const logs: string[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => void logs.push(args.join(" "));
  reloadSnapshots();
  const known = isSnapshot(snap.run.runId);
  console.error = consoleError;
  check("a broken file is skipped and logged, and the others still load", known && logs.some((l) => /skipped broken\.json/.test(l)), logs.join(" | "));
  await rm(path.join(dir, "broken.json"));

  // The working copy in storage goes away; the snapshot is what's served.
  await deleteRun(snap.run.runId);
  const served = await getRun(snap.run.runId);
  check("getRun serves the snapshot, with an empty conversation", served?.runId === snap.run.runId && served.messages.length === 0 && served.trips?.length === 2);
  check("saving over a snapshot is refused", /saved suggested trip and can't be changed/.test(await errorOf(() => saveRun({ ...(served as SavedRun), answer: "changed" }))));
  check("updating a snapshot is refused", /saved suggested trip and can't be changed/.test(await errorOf(() => updateRun(snap.run.runId, (r) => r))));
  await deleteRun(snap.run.runId);
  check("deleting a snapshot does nothing", (await getRun(snap.run.runId)) !== null);
  // Changing a snapshot (Issue 065) is a new live search for its sentence plus the change, linked back to it.
  const refine = await prepareRun({ message: " nonstop only ", parentRunId: snap.run.runId });
  check(
    "refining a snapshot searches its sentence plus the change, from no earlier conversation, linked back to it",
    refine.message === `${snap.snapshot.message}\n\nChange from that search: nonstop only` && refine.parent?.runId === snap.run.runId && refine.parent.messages.length === 0,
    JSON.stringify(refine.message),
  );
  check("an empty change to a snapshot is still refused", (await errorOf(() => prepareRun({ message: " ", parentRunId: snap.run.runId }))) !== "");
  check("the snapshot's run says when it was saved", served?.savedSearch?.capturedAt === "2026-11-13T20:00:00.000Z");

  // Return flights: the saved ones for the best match, and a plain answer for the rest; no lookup, no code needed.
  const fetchBefore = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched++;
    return new Response("{}");
  }) as typeof fetch;
  const ask = (tripId: string) =>
    returnPost(new Request(`http://localhost/api/run/${snap.run.runId}/trips/${tripId}/return`, { method: "POST" }), {
      params: Promise.resolve({ runId: snap.run.runId, tripId }),
    });
  const bestAnswer = await ask(best!.tripId);
  const bestBody = (await bestAnswer.json()) as { options?: unknown[] };
  const otherId = snap.run.trips![1].tripId;
  const otherAnswer = await ask(otherId);
  const otherBody = (await otherAnswer.json()) as { error?: string };
  // The same with the trips marked as live searches, which would otherwise need the code.
  const live = { ...snap, run: { ...snap.run, trips: snap.run.trips!.map((t) => ({ ...t, flight: { ...t.flight, source: "serpapi" as const } })) } };
  await writeSnapshot(live);
  reloadSnapshots();
  const liveOther = await ask(otherId);
  const liveOtherBody = (await liveOther.json()) as { error?: string };
  globalThis.fetch = fetchBefore;
  check("the best match's saved return flights are served", bestAnswer.status === 200 && (bestBody.options?.length ?? 0) > 0);
  check("another trip's return flights say to run a live search", otherAnswer.status === 200 && otherBody.error === SNAPSHOT_RETURNS, JSON.stringify(otherBody));
  check("even for live-search trips, no code is asked for and nothing is looked up", liveOther.status === 200 && liveOtherBody.error === SNAPSHOT_RETURNS && fetched === 0, `${liveOther.status} ${JSON.stringify(liveOtherBody)} fetches=${fetched}`);

  console.log(failures === 0 ? "\nAll snapshot checks passed." : `\n${failures} snapshot check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
