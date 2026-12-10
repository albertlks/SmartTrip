// Run with: npx tsx mcp-server/test-activities.ts
// No API calls: activities come from the saved Google Maps search (data/fixtures/serpapi-maps-SEA-things-to-do.json),
// the live path uses a stubbed fetch, and the cache lives in a temporary folder.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createServer } from "./createServer";
import { AREA_MILES, assignAreas } from "./lib/activityAreas";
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
const chihuly = list.find((a) => a.name === "Chihuly Garden and Glass");
check(
  "Google's categories are kept, without the generic \"Tourist attraction\"",
  JSON.stringify(chihuly?.categories) === JSON.stringify(["Art museum"]) && list.every((a) => !a.categories?.includes("Tourist attraction")),
  JSON.stringify(list.map((a) => a.categories)),
);

// ---- areas: places within about a mile share a letter (Issue 055) ----
const areaOf = (records: ActivityRecord[], name: string) => records.find((a) => a.name === name)?.area;
const placed = assignAreas(list, []);
same("Kerry Park and Chihuly Garden and Glass (Queen Anne, Seattle Center) share an area", [areaOf(placed, "Kerry Park"), areaOf(placed, "Chihuly Garden and Glass")], ["A", "A"]);
same(
  "the three downtown places share another",
  ["Argosy Cruises - Seattle Waterfront", "Sky View Observatory - Columbia Center", "Klondike Gold Rush National Historical Park"].map((n) => areaOf(placed, n)),
  ["E", "E", "E"],
);
same("Discovery Park, 5 miles out, has its own", placed.filter((a) => a.area === areaOf(placed, "Discovery Park")).length, 1);
const nearChihuly: ActivityRecord = { ...chihuly!, id: "a-new-01", name: "Museum of Pop Culture", latitude: chihuly!.latitude + 0.002 };
const far: ActivityRecord = { ...chihuly!, id: "a-new-02", name: "Far away", latitude: chihuly!.latitude + 0.5 };
same(
  `a later search's place within ${AREA_MILES} mile of an earlier one gets its letter; a new place the next unused one`,
  assignAreas([nearChihuly, far], placed).map((a) => a.area),
  ["A", "F"],
);
same("a place seen before keeps its letter", assignAreas([list[0]], placed)[0].area, placed[0].area);
same("other destinations have their own letters", assignAreas([{ ...far, destination: "LAS" }], placed)[0].area, "A");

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
check(
  "each result shows the model its area and categories",
  things.data.results.every((a: { area?: string }) => /^[A-Z]$/.test(a.area ?? "")) && things.data.results.some((a: { categories?: string[] }) => a.categories?.includes("Art museum")),
  things.text.slice(0, 300),
);
const again = await call("searchActivities", { destination: "SEA", query: "museums" });
same("a second search in the run keeps the same letters", again.data.results.map((a: { area: string }) => a.area), things.data.results.map((a: { area: string }) => a.area));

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

// ---- dayPlan: which places on which day (Issue 055) ----
const byName = (name: string) => things.data.results.find((a: { name: string }) => a.name === name).id as string;
const [kerry, chihulyId, klondike, volunteer] = ["Kerry Park", "Chihuly Garden and Glass", "Klondike Gold Rush National Historical Park", "Volunteer Park"].map(byName);
const planned = (dayPlan: unknown[], activityIds = [kerry, chihulyId, volunteer]) =>
  call("presentTrips", { budget: 5000, travelers: 2, trips: [{ ...trip(activityIds), dayPlan }] });
const good = await planned([
  { date: "2026-12-14", activityIds: [volunteer], rainyDayId: klondike },
  { date: "2026-12-12", activityIds: [kerry, chihulyId] },
]);
const savedPlan = ctx.trips?.[0].dayPlan;
same(
  "a day plan is saved sorted by date, with the rainy-day place looked up",
  [good.isError, savedPlan?.map((d) => [d.date, d.activityIds.length, d.rainyDay?.name ?? null])],
  [false, [["2026-12-12", 2, null], ["2026-12-14", 1, "Klondike Gold Rush National Historical Park"]]],
);
same("the allowance doesn't change with the plan", ctx.trips?.[0].totals.activityAllowance, 320);
const problems: [string, unknown[], RegExp, string[]?][] = [
  ["a date outside the stay", [{ date: "2026-12-16", activityIds: [kerry, chihulyId, volunteer] }], /date 2026-12-16 is outside the stay \(2026-12-11 to 2026-12-15\)/],
  ["a date given twice", [{ date: "2026-12-12", activityIds: [kerry] }, { date: "2026-12-12", activityIds: [chihulyId, volunteer] }], /lists 2026-12-12 twice/],
  ["a place not in activityIds", [{ date: "2026-12-12", activityIds: [kerry, chihulyId, volunteer, klondike].slice(1) }], /has a-[0-9a-f]{4}-0\d, which isn't in the trip's activityIds[\s\S]*is in activityIds but on no day/],
  ["a place on two days", [{ date: "2026-12-12", activityIds: [kerry, chihulyId] }, { date: "2026-12-13", activityIds: [kerry, volunteer] }], /is planned on 2026-12-12 and again on 2026-12-13/],
  ["a place on no day", [{ date: "2026-12-12", activityIds: [kerry, chihulyId] }], /is in activityIds but on no day of the dayPlan\.[\s\S]*Put each place on a day/],
  ["a rainy-day place already on that day", [{ date: "2026-12-12", activityIds: [kerry, chihulyId, volunteer], rainyDayId: chihulyId }], /rainy-day place for 2026-12-12, a-[0-9a-f]{4}-0\d, is already planned that day/],
  ["more than 3 places a day", [{ date: "2026-12-12", activityIds: [kerry, chihulyId, volunteer, klondike] }], /at most 3 places a day/, [kerry, chihulyId, volunteer, klondike]],
  ["a day plan without activityIds", [{ date: "2026-12-12", activityIds: [kerry] }], /dayPlan lists days, but the trip has no activityIds/, []],
];
for (const [label, dayPlan, pattern, activityIds] of problems) {
  const r = await planned(dayPlan, activityIds);
  check(`dayPlan rejects ${label}, with a fix`, r.isError && pattern.test(r.text), r.text);
}
const unknownRainy = await planned([{ date: "2026-12-12", activityIds: [kerry, chihulyId, volunteer], rainyDayId: "a-0000-99" }]);
check("an unknown rainy-day id is a clear error", unknownRainy.isError && /unknown activityId "a-0000-99"/.test(unknownRainy.text), unknownRainy.text);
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
