// Run with: npx tsx mcp-server/test-activities.ts
// No API calls: activities come from the saved Google Maps search (data/fixtures/serpapi-maps-SEA-things-to-do.json),
// the live path uses a stubbed fetch, and the cache lives in a temporary folder.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createServer } from "./createServer";
import { activityParams, findActivities, mapGoogleMaps, MIN_REVIEWS, weightedRating, type ActivityRecord } from "./lib/activityProviders";
import { newRunContext } from "./lib/runContext";
import { validateItinerary } from "./lib/validateItinerary";

// Weather comes from saved Open-Meteo fixtures, so presentTrips makes no network calls.
process.env.SMARTTRIP_WEATHER = "fixture";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}
async function errorOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const FIXTURE = path.resolve(import.meta.dirname, "../data/fixtures/serpapi-maps-SEA-things-to-do.json");
const fixture = JSON.parse(await readFile(FIXTURE, "utf8"));
const SEA = { destination: "SEA", query: "things to do" };
process.env.SMARTTRIP_CACHE_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-activities-"));

// ---- the saved Seattle search ----
process.env.ACTIVITY_PROVIDER = "fixture";
const saved = await findActivities(SEA, newRunContext());
const list = saved.results;
check(`the saved search maps to the 8 best places (${list.length})`, list.length === 8 && saved.source === "fixture");
check(
  "ranked by rating weighted by reviews, best first",
  list.every((a, i) => i === 0 || weightedRating(list[i - 1].rating, list[i - 1].reviews) >= weightedRating(a.rating, a.reviews)),
  list.map((a) => `${a.name} ${a.rating}/${a.reviews}`).join("; "),
);
check(
  "every place has an id, a name, a rating, at least 20 reviews, and coordinates",
  list.every((a) => /^a-[0-9a-f]{4}-0\d$/.test(a.id) && a.name && a.rating > 0 && a.reviews >= MIN_REVIEWS && a.latitude && a.longitude),
);
check("no saved place has a price level, and none is invented", list.every((a) => a.priceLevel === undefined));
check(
  "distance from Seattle's centre is computed for each place",
  list.every((a) => typeof a.milesFromCenter === "number" && a.milesFromCenter < 10),
  list.map((a) => a.milesFromCenter).join(", "),
);
check("the saved search's own query is reported", saved.savedQuery === "seattle things to do", saved.savedQuery);
const museums = await findActivities({ destination: "SEA", query: "museums" }, newRunContext());
check(
  "another query uses the destination's saved search and says which search it was",
  museums.results.length === 8 && museums.savedQuery === "seattle things to do",
);
check("a destination with no saved search says so", /No saved activity search for LAS/.test(await errorOf(findActivities({ destination: "LAS", query: "things to do" }, newRunContext()))));

// ---- mapping rules, with made-up places ----
const place = (over: object) => ({ title: "Place", rating: 4.5, reviews: 500, type: "Park", gps_coordinates: { latitude: 47.6, longitude: -122.3 }, ...over });
const mapped = mapGoogleMaps(
  {
    local_results: [
      place({ title: "Few reviews", reviews: MIN_REVIEWS - 8 }),
      place({ title: "Pricey", price: "$$" }),
      place({ title: "Odd price", price: "about $20" }),
      place({ title: "No location", gps_coordinates: undefined }),
      place({ title: "No rating", rating: undefined }),
    ],
  },
  SEA,
  "fixture",
  null,
);
const names = mapped.map((a) => a.name);
check("places with fewer than 20 reviews are left out", !names.includes("Few reviews"));
check("places without a rating or a location are left out", !names.includes("No location") && !names.includes("No rating"));
check('a "$$" price level is kept', mapped.find((a) => a.name === "Pricey")?.priceLevel === "$$");
check("anything else in the price field is left out, never guessed", mapped.find((a) => a.name === "Odd price")?.priceLevel === undefined);
check("without a known city centre there is no distance", mapped.every((a) => a.milesFromCenter === undefined));
check("a 4.9 from 30 reviews ranks below a 4.7 from 25,000", weightedRating(4.9, 30) < weightedRating(4.7, 25_000));

// ---- the live search ----
same("Seattle searches things to do in Seattle, centred downtown", await activityParams(SEA), {
  type: "search",
  q: "things to do in Seattle",
  ll: "@47.6062,-122.3321,14z",
  hl: "en",
});
const dulles = await activityParams({ destination: "IAD", query: "museums" });
check("Washington Dulles searches Washington, centred on the airport (not a popular destination)", dulles.q === "museums in Washington" && dulles.ll.startsWith("@38.9445,-77.4558"), JSON.stringify(dulles));

process.env.ACTIVITY_PROVIDER = "serpapi";
process.env.SERPAPI_API_KEY = "test-key";
const sent: URL[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  sent.push(new URL(String(input)));
  return Response.json(fixture);
};
const live = await findActivities(SEA, newRunContext());
globalThis.fetch = realFetch;
check(
  "a live search goes through SerpApi's google_maps engine, once",
  sent.length === 1 && sent[0].searchParams.get("engine") === "google_maps" && sent[0].searchParams.get("q") === "things to do in Seattle",
  sent.map((u) => u.search).join(" | "),
);
check("live places are labelled serpapi with their cache state", live.results.length === 8 && live.results.every((a) => a.source === "serpapi" && a.cache === "miss"));
delete process.env.SERPAPI_API_KEY;

process.env.ACTIVITY_PROVIDER = "mock";
check("there are no sample activities, and the error says what to do", /no sample activities/.test(await errorOf(findActivities(SEA, newRunContext()))));

// ---- the tool, and the allowance in presentTrips ----
process.env.ACTIVITY_PROVIDER = "fixture";
process.env.FLIGHT_PROVIDER = "mock";
process.env.HOTEL_PROVIDER = "mock";
const ctx = newRunContext();
const server = createServer(ctx);
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: "smarttrip-test", version: "0.2.0" });
await client.connect(clientSide);
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  return { isError: Boolean(r.isError), text, data: r.isError ? null : JSON.parse(text) };
};
const dates = { departDate: "2026-12-11", returnDate: "2026-12-15" };
const flights = await call("searchFlights", { origin: "HNL", destination: "SEA", ...dates });
const hotels = await call("searchHotels", { destination: "SEA", checkIn: dates.departDate, checkOut: dates.returnDate, travelers: 2 });
const things = await call("searchActivities", { destination: "SEA" });
check(
  "searchActivities gives the model names and ratings, without coordinates",
  things.data?.count === 8 && !things.text.includes("latitude") && things.data.results[0].name && things.data.savedQuery === "seattle things to do",
  things.text.slice(0, 200),
);
check("its records are saved for presentTrips", things.data.results.every((a: { id: string }) => ctx.results.get(a.id)?.kind === "activity"));

const trip = (activityIds?: string[]) => ({ flightId: flights.data.results[0].id, hotelId: hotels.data.results[0].id, activityIds, reason: "Scripted." });
const ids = things.data.results.slice(0, 2).map((a: { id: string }) => a.id);
const withActivities = await call("presentTrips", { budget: 5000, travelers: 2, trips: [trip(ids)] });
const tripWith = ctx.trips?.[0];
const without = await call("presentTrips", { budget: 5000, travelers: 2, trips: [trip()] });
const tripWithout = ctx.trips?.[0];
check(
  "2 travelers, 4 nights, with activities: a $320 allowance ($40 x 2 x 4) is in the total",
  !withActivities.isError && tripWith?.totals.activityAllowance === 320 && tripWith.activities.length === 2,
  JSON.stringify(tripWith?.totals),
);
check(
  "the same trip without activities adds nothing",
  !without.isError && tripWithout?.totals.activityAllowance === 0 && withActivities.data.trips[0].total - without.data.trips[0].total === 320,
);
process.env.ACTIVITY_ALLOWANCE = "50";
await call("presentTrips", { budget: 5000, travelers: 2, trips: [trip(ids)] });
check("ACTIVITY_ALLOWANCE changes the daily amount ($50 x 2 x 4 = $400)", ctx.trips?.[0].totals.activityAllowance === 400);
delete process.env.ACTIVITY_ALLOWANCE;
const unknown = await call("presentTrips", { budget: 5000, travelers: 2, trips: [trip(["a-0000-99"])] });
check("an unknown activity id is a clear error", unknown.isError && /unknown activityId "a-0000-99"/.test(unknown.text), unknown.text);
await client.close();
await server.close();

// ---- validateItinerary: activities belong to the trip's destination ----
const lasPlace: ActivityRecord = { ...ctx.results.get(ids[0]) as ActivityRecord, id: "a-las-01", destination: "LAS", name: "Fountains" };
const records = { flight: ctx.results.get(flights.data.results[0].id), hotel: ctx.results.get(hotels.data.results[0].id) } as Parameters<typeof validateItinerary>[0]["trips"][number];
const wrongCity = validateItinerary({ budget: 5000, travelers: 2, trips: [{ ...records, activities: [lasPlace] }] });
check(
  "an activity from another city is reported as ACTIVITY_DESTINATION",
  !wrongCity.ok && wrongCity.violations[0]?.code === "ACTIVITY_DESTINATION" && /is in LAS, but the trip goes to SEA/.test(wrongCity.violations[0].message),
  JSON.stringify(wrongCity.violations),
);

function same(name: string, actual: unknown, expected: unknown) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}`);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll activity checks passed");
process.exit(failures ? 1 : 0);
