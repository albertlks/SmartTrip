// Run with: npx tsx mcp-server/test-budget-gap.ts
// No API calls: budgetGap reads hand-made flight and hotel records from a run context, and every total is checked
// against what presentTrips (buildTrips) computes for the same package.
import type { ActivityRecord } from "./lib/activityProviders";
import { budgetGap, type BudgetGap } from "./lib/budgetGap";
import type { HotelRecord } from "./lib/data";
import type { FlightRecord } from "./lib/flightProviders";
import { newRunContext, type RunContext } from "./lib/runContext";
import { buildTrips, type TripChoice } from "./lib/trips";
import { registerBudgetGap } from "./tools/budgetGap";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}
const same = (name: string, actual: unknown, expected: unknown) =>
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

const flight = (id: string, price: number, stops: number, airline: string): FlightRecord => ({
  kind: "flight",
  id,
  source: "mock",
  tripType: "round trip",
  origin: "HNL",
  destination: "SEA",
  departDate: "2026-12-11",
  returnDate: "2026-12-15",
  stops,
  segments: [],
  layovers: [],
  redEye: false,
  airline,
  price,
});
const hotel = (id: string, name: string, pricePerNight: number, milesToAirport: number, guests = 2): HotelRecord => ({
  kind: "hotel",
  id,
  source: "mock",
  destination: "SEA",
  name,
  city: "Seattle",
  pricePerNight,
  milesToAirport,
  checkIn: "2026-12-11",
  checkOut: "2026-12-15",
  nights: 4,
  guests,
  stayTotal: pricePerNight * 4,
});

// The relax-one-step situation: 2 travelers, $1,150, "nonstop". Rides are ($8 + $2.50/mile) per car, both ways.
const records = [
  flight("fN", 520, 0, "Alaska"),
  flight("f1", 385, 1, "Delta"),
  flight("f2", 310, 2, "United"),
  flight("fOther", 200, 0, "Hawaiian"), // other dates: never offered
  hotel("hA", "Pike Place Inn", 135, 14),
  hotel("hB", "Capitol Hill Hostel", 55, 15),
  hotel("hSolo", "Solo Pod", 40, 15, 1), // searched for 1 guest: never offered for 2 travelers
];
records[3] = { ...(records[3] as FlightRecord), departDate: "2026-12-12" };
const place: ActivityRecord = { kind: "activity", id: "a1", source: "fixture", destination: "SEA", name: "Kerry Park", rating: 4.8, reviews: 19988, latitude: 47.6, longitude: -122.4 };

function context(budget: number, preferences = ["nonstop"]): RunContext {
  const ctx = newRunContext();
  for (const r of [...records, place]) ctx.results.set(r.id, r);
  ctx.request = { travelers: 2, budget, departDate: "2026-12-11", returnDate: "2026-12-15", originCodes: ["HNL"], destinationCodes: [["SEA"]], preferences };
  return ctx;
}
const present = (ctx: RunContext, choice: Omit<TripChoice, "reason">) => {
  ctx.trips = buildTrips([{ ...choice, reason: "Test." }], ctx.request!.budget!, 2, ctx);
  return ctx.trips[0];
};
const ids = (gap: BudgetGap) => gap.options.map((o) => `${o.flightId}+${o.hotelId}`);

// ---- over budget: which packages close the gap ----
const ctx = context(1150);
const trip = present(ctx, { flightId: "fN", hotelId: "hA" });
const gap = budgetGap(trip, ctx);
// 520 x 2 + 135 x 4 + (8 + 2.5 x 14) x 2 = 1040 + 540 + 86
same("the trip's total and gap come from the server", [gap.total, gap.budget, gap.gap], [1666, 1150, 516]);
same(
  "fitting options come first, the smallest step (1 stop) before 2 stops, then the cheapest single changes",
  ids(gap),
  ["f1+hB", "f2+hB", "f2+hA", "fN+hB"],
);
const first = gap.options[0];
same("the first option fits and names the preference it relaxes", [first.total, first.saves, first.fits, first.relaxes], [1081, 585, true, ["nonstop"]]);
same("its changes are described in words, without prices", first.changes, "flight: nonstop → 1 stop (Delta); hotel: Pike Place Inn → Capitol Hill Hostel");
same("a hotel-only change keeps the flight and relaxes nothing", gap.options.find((o) => o.flightId === "fN")?.relaxes, []);
check("a hotel searched for the wrong number of guests is never offered", !ids(gap).some((id) => id.includes("hSolo")));
check("a flight for other dates is never offered", !ids(gap).some((id) => id.includes("fOther")));
same("the cheapest possible package is reported", gap.cheapestPossible, { flightId: "f2", hotelId: "hB", total: 931, gap: 0, relaxes: ["nonstop"] });

// Every option's total is what presentTrips would show for the same package.
for (const o of gap.options) {
  const shown = present(context(1150), {
    flightId: o.flightId,
    hotelId: o.hotelId,
    ...(o.relaxes.length ? { relaxedPreference: { preference: o.relaxes[0], how: "test" } } : {}),
  });
  same(`${o.flightId}+${o.hotelId} totals the same as presentTrips (${o.total})`, shown.totals.total, o.total);
}

// ---- within budget, impossible budget, no preferences ----
const roomy = context(2000);
const fits = budgetGap(present(roomy, { flightId: "fN", hotelId: "hA" }), roomy);
same("a trip within budget has a gap of 0 and no options", [fits.gap, fits.options.length], [0, 0]);
const tight = context(800);
const impossible = budgetGap(present(tight, { flightId: "fN", hotelId: "hA" }), tight);
check("with an impossible budget no option fits", impossible.options.length > 0 && impossible.options.every((o) => !o.fits), JSON.stringify(impossible.options));
same("the cheapest package is listed first, and cheapestPossible says how far over it is", [ids(impossible)[0], impossible.cheapestPossible?.gap], ["f2+hB", 131]);
const open = context(1150, []);
same("without recorded preferences nothing counts as relaxed", budgetGap(present(open, { flightId: "fN", hotelId: "hA" }), open).options[0].relaxes, []);

// ---- activities: dropping them is a lever of its own ----
const sights = context(1150);
const withPlaces = present(sights, { flightId: "fN", hotelId: "hA", activityIds: ["a1"] });
const sightsGap = budgetGap(withPlaces, sights);
// The allowance is $40 x 2 travelers x 4 nights.
same("the activity allowance is in the trip's total", sightsGap.total, 1666 + 320);
const noPlaces = sightsGap.options.find((o) => o.flightId === "fN" && o.hotelId === "hA");
same("dropping the activities is offered on its own", [noPlaces?.keepsActivities, noPlaces?.saves, noPlaces?.changes], [false, 320, "same flight; same hotel; no activities (no allowance)"]);
check("options that keep the activities include the allowance", sightsGap.options.filter((o) => o.keepsActivities).every((o) => o.total > 320));

// ---- the tool: errors are readable ----
type Handler = (args: { tripId?: string }) => Promise<{ isError?: boolean; content: { text: string }[] }>;
let handler: Handler | null = null;
const toolCtx = newRunContext();
registerBudgetGap({ registerTool: (_name: string, _def: unknown, h: Handler) => (handler = h) } as never, toolCtx);
const textOf = async (args: { tripId?: string }) => (await handler!(args)).content[0].text;
check("before presentTrips the tool says to call it first", /call presentTrips first/.test(await textOf({})));
Object.assign(toolCtx, { results: ctx.results, request: ctx.request, trips: ctx.trips });
check("an unknown tripId names the trips shown", /Unknown tripId "t9"\. The trips shown are t1/.test(await textOf({ tripId: "t9" })));
same("without a tripId it reads the best match", JSON.parse(await textOf({})).tripId, "t1");

console.log(failures ? `\n${failures} check(s) failed` : "\nAll budgetGap checks passed");
process.exit(failures ? 1 : 0);
