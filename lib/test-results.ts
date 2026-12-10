// Run with: npx tsx lib/test-results.ts
// No network: checks the results page's formatting and the row view built from a saved trip.
// Hawaii time, where a UTC slip would show Dec 11 as Dec 10.
process.env.TZ = "Pacific/Honolulu";

import type { TripRequest } from "@/agent/recordRequest";
import { formatDay, formatDayRange, formatDuration, formatMoney, formatTime } from "./format";
import { editMessage, editStart, parseEdit, toChips } from "./requestChips";
import { ago, freshness, traceSource, weatherFreshness } from "./freshness";
import { iconFor, weatherHint, weatherView } from "./weatherView";
import { activitiesOf, activityView, allowancePerDay, dayByDay, assumptions, costLines, relaxedNote, returnMode, returnPriceLabel, revisedInto, skillsUsed, traceArgs, traceRound, traceSummary, whatChanged } from "./tripDetail";
import { activitySummary, priceLevelView, shownTrips, toRowView, type PublicRun, type PublicTrip } from "./tripRow";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}
const same = (name: string, actual: unknown, expected: unknown) =>
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

// ---- formatting ----
same("whole dollars have no cents", formatMoney(1500), "$1,500");
same("cents show when there are some", formatMoney(1249.5), "$1,249.50");
same("durations show hours and padded minutes", formatDuration(126), "2h 06m");
same("whole hours drop the minutes", formatDuration(60), "1h");
same("short durations show minutes only", formatDuration(45), "45m");
same("a calendar date keeps its day in Hawaii", formatDay("2026-12-11"), "Fri, Dec 11");
same("a range in one month names it once", formatDayRange("2026-12-11", "2026-12-14"), "Dec 11–14");
same("a range across months names both", formatDayRange("2026-12-28", "2027-01-02"), "Dec 28 – Jan 2");
same("evening times use PM", formatTime("23:10"), "11:10 PM");
same("morning times drop the leading zero", formatTime("07:05"), "7:05 AM");
same("just after midnight is 12 AM", formatTime("00:25"), "12:25 AM");
same("noon hour is PM", formatTime("12:40"), "12:40 PM");

// ---- row view ----
const request: TripRequest = {
  origin: "Honolulu",
  destinations: ["Las Vegas"],
  destinationsFromIdeas: false,
  departDate: "2026-12-11",
  returnDate: "2026-12-14",
  travelers: 2,
  travelersDefaulted: false,
  budget: 1400,
  preferences: [],
  question: null,
  missing: [],
};

const redEye: PublicTrip = {
  tripId: "t1",
  rank: 1,
  bestMatch: true,
  reason: "Cheapest combination.",
  destination: "LAS",
  travelers: 2,
  flight: {
    kind: "flight",
    id: "f022",
    source: "mock",
    tripType: "round trip",
    origin: "HNL",
    originAirport: "Honolulu Intl",
    destination: "LAS",
    destinationAirport: "Harry Reid Intl",
    departDate: "2026-12-11",
    returnDate: "2026-12-14",
    departTime: "23:10",
    arriveDate: "2026-12-12",
    arriveTime: "07:05",
    durationMinutes: 354,
    stops: 0,
    segments: [{ airline: "Allegiant", flightNumber: "G4 1251", from: "HNL", to: "LAS" }],
    layovers: [],
    redEye: true,
    airline: "Allegiant",
    flightNumber: "G4 1251",
    price: 330,
  },
  hotel: {
    id: "h032",
    destination: "LAS",
    name: "Desert Palms Motel",
    city: "Las Vegas",
    area: "East of the Strip",
    tier: "budget",
    pricePerNight: 60,
    rating: 3.4,
    milesToAirport: 3,
    milesToDowntown: 5,
    notes: "",
    kind: "hotel",
    source: "mock",
    checkIn: "2026-12-11",
    checkOut: "2026-12-14",
    nights: 3,
    stayTotal: 180,
  },
  activities: [],
  weather: null,
  totals: { flights: 660, hotel: 180, transport: 31, activityAllowance: 0, total: 871, budget: 1400, difference: 529 },
  withinBudget: true,
  sources: { flight: "mock", hotel: "mock" },
};

const row = toRowView(redEye, request);
same("times run from departure to arrival", row.times, "11:10 PM – 7:05 AM");
same("a next-day arrival is marked +1", row.arriveOffset, "+1");
same("the departure day is shown", row.departDay, "Fri, Dec 11");
same("airports keep code and name", [row.from, row.to], [{ code: "HNL", name: "Honolulu Intl" }, { code: "LAS", name: "Harry Reid Intl" }]);
same("nonstop has no layover text", [row.stops, row.layovers], ["Nonstop", null]);
same("total time comes from the flight", row.duration, "5h 54m");
check("the red-eye flag is passed through", row.redEye);
same("airline and flight number come from the segments", [row.airline, row.flightNumbers], ["Allegiant", "G4 1251"]);
same("the return day comes from the request", row.returnDay, "Return Mon, Dec 14");
same("hotel price and nights", [row.hotel.nightly, row.hotel.nights], ["$60/night", "3 nights"]);
same("the total and who it covers", [row.total, row.travelers], ["$871", "total for 2 travelers"]);
same("under budget is good news", row.budget, { text: "$529 under budget", tone: "success" });
same("without the airport's city the place is the hotel's city", row.place, "Las Vegas");
same("the airport's city wins over the hotel's suburb", toRowView({ ...redEye, hotel: { ...redEye.hotel, city: "Paradise" } }, request, "Las Vegas").place, "Las Vegas");

const overBudget = toRowView({ ...redEye, withinBudget: false, totals: { ...redEye.totals, total: 1520, difference: -120 } }, request);
same("over budget is a warning with the gap", overBudget.budget, { text: "$120 over budget", tone: "warning" });

const withStops = toRowView(
  {
    ...redEye,
    flight: {
      ...redEye.flight,
      departTime: undefined,
      arriveTime: undefined,
      arriveDate: undefined,
      stops: 2,
      redEye: false,
      segments: [
        { airline: "United", flightNumber: "UA 1", from: "HNL", to: "LAX" },
        { airline: "United", flightNumber: "UA 2", from: "LAX", to: "SFO" },
        { airline: "Alaska", flightNumber: "AS 3", from: "SFO", to: "LAS" },
      ],
      layovers: [{ airport: "LAX", minutes: 287 }, { airport: "SFO" }],
    },
  },
  null,
);
same("stops are counted", withStops.stops, "2 stops");
same("layovers list duration and airport, or just the airport", withStops.layovers, "4h 47m at LAX, at SFO");
same("airlines and flight numbers list each one once", [withStops.airline, withStops.flightNumbers], ["United, Alaska", "UA 1, UA 2, AS 3"]);
same("missing times show nothing rather than a guess", [withStops.times, withStops.arriveOffset], [null, null]);
same("without a request the return day comes from the hotel stay", withStops.returnDay, "Return Mon, Dec 14");

// ---- request chips ----
const chips = toChips({ ...request, destinationsFromIdeas: true, travelersDefaulted: true, preferences: ["nonstop"] });
same(
  "chips show each field with its value",
  chips.map((c) => `${c.label}: ${c.value}`),
  ["From: Honolulu", "To: Las Vegas", "Dates: Dec 11–14", "Travelers: 2", "Budget: $1,400", "Prefers: nonstop"],
);
same("destinations the agent picked are marked suggested", chips[1].kind === "field" && chips[1].note, "suggested");
same("a default traveler count is marked assumed", chips[3].kind === "field" && chips[3].note, "assumed");
const missing = toChips({ ...request, budget: null, departDate: null });
same(
  "missing fields say so and are flagged",
  missing.filter((c) => c.kind === "field" && c.missing).map((c) => `${c.label}: ${c.value}`),
  ["Dates: Not set", "Budget: Not set"],
);
same("an unset budget starts blank in the editor", editStart("budget", { ...request, budget: null }), { value: "" });

same(
  "a budget edit says what changes and keeps the rest",
  editMessage({ field: "budget", value: 1200 }),
  "Change the total budget to $1,200. Keep everything else the same.",
);
same(
  "a dates edit gives readable and exact dates",
  editMessage({ field: "dates", departDate: "2026-12-12", returnDate: "2026-12-16" }),
  "Change the dates to Dec 12–16, 2026 (depart 2026-12-12, return 2026-12-16). Keep everything else the same.",
);
same(
  "removing a preference names it",
  editMessage({ field: "removePreference", value: "nonstop" }),
  'Drop the preference "nonstop". Keep everything else the same.',
);

same("a budget can be typed with $ and commas", parseEdit("budget", { value: "$1,250" }), { edit: { field: "budget", value: 1250 } });
check("an empty budget is refused", "error" in parseEdit("budget", { value: "" }));
check("a zero budget is refused", "error" in parseEdit("budget", { value: "0" }));
check("0 travelers is refused", "error" in parseEdit("travelers", { value: "0" }));
check("a fraction of a traveler is refused", "error" in parseEdit("travelers", { value: "1.5" }));
same("travelers parse to a number", parseEdit("travelers", { value: "3" }), { edit: { field: "travelers", value: 3 } });
same(
  "a return before departure is refused",
  parseEdit("dates", { departDate: "2026-12-15", returnDate: "2026-12-11" }),
  { error: "The return date must be after the departure date." },
);
check("a missing date is refused", "error" in parseEdit("dates", { departDate: "2026-12-15", returnDate: "" }));
check("a blank destination is refused", "error" in parseEdit("destinations", { value: "   " }));
same("text is trimmed", parseEdit("origin", { value: "  Hilo " }), { edit: { field: "origin", value: "Hilo" } });

// ---- trip detail ----
const lines = costLines(redEye);
same("cost lines are flights, hotel, and airport rides", lines.map((l) => l.label), ["Flights", "Hotel", "Airport rides"]);
same("the cost lines add up to the saved total", lines.reduce((sum, l) => sum + l.amount, 0), redEye.totals.total);
same("flights show fare times travelers", lines[0].detail, "$330 round trip × 2 travelers");
check("airport rides are marked as an estimate", lines[2].estimate === true);
same(
  "an activity allowance appears only when there is one",
  costLines({ ...redEye, totals: { ...redEye.totals, activityAllowance: 80, total: 951 } }).map((l) => l.label).at(-1),
  "Activities",
);

const always = assumptions(redEye, request);
check("assumptions always explain the fare and the ride estimate", always.some((a) => /round-trip fares per person/.test(a)) && always.some((a) => /rideshare/.test(a)));
check("sample data is called sample data", always.some((a) => /Flights are sample data/.test(a)));
check("no traveler assumption when the user said how many", !always.some((a) => /assumes 1 traveler/.test(a)));
const assumedAll = assumptions(
  { ...redEye, travelers: 3, sources: { flight: "fixture", hotel: "mock" } },
  { ...request, travelersDefaulted: true, destinationsFromIdeas: true },
);
check("a default traveler count is stated", assumedAll.some((a) => /assumes 1 traveler/.test(a)));
check("3+ travelers get the one-room caveat", assumedAll.some((a) => /one room; a group of 3/.test(a)));
check("suggested destinations are stated", assumedAll.some((a) => /suggested this destination/.test(a)));
check("fixture flights are called a saved search", assumedAll.some((a) => /saved Google Flights search/.test(a)));

// ---- relaxed preferences and the agent's assumptions (Issues 048 and 049) ----
const relaxedTrip: PublicTrip = {
  ...redEye,
  relaxedPreference: { preference: "nonstop", how: "1 stop via SFO." },
  assumptions: ["Used LAS, Las Vegas's main airport.", "flight prices are round-trip fares per person: the return flight is included"],
};
same("a relaxed trip gets a note from its saved fields", relaxedNote(relaxedTrip), {
  title: 'You asked for "nonstop"',
  body: "This trip relaxes it: 1 stop via SFO.",
});
same("a trip that meets every preference has no note", relaxedNote(redEye), null);
same("an older trip without the field has no note", relaxedNote({ ...redEye, relaxedPreference: undefined }), null);
const ordered = assumptions(relaxedTrip, request);
same("the agent's assumptions come first, then the relaxed preference", ordered.slice(0, 2), [
  "Used LAS, Las Vegas's main airport.",
  'Relaxed "nonstop" for this trip: 1 stop via SFO.',
]);
same(
  "an agent assumption that repeats a standard one is shown once",
  ordered.filter((a) => /round-trip fares per person/i.test(a)).length,
  1,
);
same("an older trip's assumptions are unchanged", assumptions({ ...redEye, assumptions: undefined, relaxedPreference: undefined }, request), always);
same("a relaxed trip's row has a warning badge with how in its tooltip", toRowView(relaxedTrip, request).relaxed, { text: "Relaxed: nonstop", title: "1 stop via SFO." });
same("a row that relaxes nothing has no badge", toRowView(redEye, request).relaxed, null);

const entry = (name: string, result: string, isError = false) => ({ step: 1, name, args: "{}", isError, result, ms: 3 });
same("a flight search reads as a count", traceSummary(entry("searchFlights", JSON.stringify({ count: 8, results: [] }))), "8 flights found");
same("one hotel is singular", traceSummary(entry("searchHotels", JSON.stringify({ count: 1, results: [{}] }))), "1 hotel found");
const skillEntry = (name: string, result: string, isError = false) => ({ ...entry("loadSkill", result, isError), args: JSON.stringify({ name }) });
same("a skill load names the skill", traceSummary(skillEntry("over-budget-revision", "Skill: over-budget-revision\n\nCall budgetGap.")), "Loaded skill over-budget-revision");
same(
  "loading a skill twice says it was already loaded",
  traceSummary(skillEntry("hotel-choice", 'Skill "hotel-choice" is already loaded above in this conversation; follow it.')),
  "Skill hotel-choice was already loaded",
);
same(
  "skills used are listed once each, in order, without failed loads",
  skillsUsed([
    skillEntry("over-budget-revision", "Skill: over-budget-revision"),
    entry("searchHotels", "{}"),
    skillEntry("Hotel-Choice", "Skill: hotel-choice"),
    skillEntry("over-budget-revision", "already loaded"),
    skillEntry("packing-list", "Unknown skill", true),
  ]),
  ["over-budget-revision", "hotel-choice"],
);
same("a run without skills used none", skillsUsed([entry("searchFlights", "{}")]), []);
same("budgetGap within budget says so", traceSummary(entry("budgetGap", JSON.stringify({ gap: 0, options: [] }))), "Within budget");
same(
  "budgetGap says how far over and how many options fit",
  traceSummary(entry("budgetGap", JSON.stringify({ gap: 262, options: [{ fits: true }, { fits: true }, { fits: false }] }))),
  "Over budget by $262; 2 options fit",
);
same("budgetGap with nothing that fits says so", traceSummary(entry("budgetGap", JSON.stringify({ gap: 50, options: [{ fits: false }] }))), "Over budget by $50; no option fits");
same("presentTrips counts trips", traceSummary(entry("presentTrips", JSON.stringify({ trips: [{}, {}] }))), "2 trips ranked and totaled");
same(
  "presentTrips counts trips that relax a preference",
  traceSummary(entry("presentTrips", JSON.stringify({ trips: [{ relaxedPreference: "nonstop" }, {}, {}] }))),
  "3 trips ranked and totaled, 1 relaxes a preference",
);
// ---- revision rounds (Issues 053 and 054) ----
const side = (flightId: string, hotelId: string, total: number, overBy: number) => ({ tripId: "t1", flightId, hotelId, total, withinBudget: overBy === 0, overBy });
// Seed 12's two rounds, ending with redEye's flight and hotel (f022 + h032) so the fixture trip is where they led.
const rounds = [
  { round: 1, before: side("f001", "h002", 1666, 866), after: side("f001", "h003", 1351, 551), saves: 315, changes: "same flight; hotel: Pike Place Inn → Capitol Hill Hostel" },
  {
    round: 2,
    before: side("f001", "h003", 1351, 551),
    after: side("f022", "h032", 931, 131),
    saves: 420,
    changes: "flight: nonstop → 2 stops (Delta); same hotel",
    relaxed: { preference: "nonstop", how: "2 stops on Delta" },
  },
];
const stillOver: PublicTrip = { ...redEye, withinBudget: false, totals: { ...redEye.totals, total: 931, budget: 800, difference: -131 } };
same("the trip the rounds led to shows each one, from the saved totals", whatChanged(rounds, stillOver), {
  steps: [
    { round: 1, changes: ["Same flight", "Hotel: Pike Place Inn → Capitol Hill Hostel"], relaxed: null, from: "$1,666 ($866 over budget)", to: "$1,351 ($551 over budget)", saves: "Saves $315" },
    { round: 2, changes: ["Flight: nonstop → 2 stops (Delta)", "Same hotel"], relaxed: "nonstop", from: "$1,351 ($551 over budget)", to: "$931 ($131 over budget)", saves: "Saves $420" },
  ],
  outcome: "Still $131 over budget after 2 rounds.",
});
const oneRound = [{ ...rounds[1], round: 1, after: side("f022", "h032", 871, 0), saves: 480 }];
same("one round that fits ends under budget", [whatChanged(oneRound, redEye)?.outcome, whatChanged(oneRound, redEye)?.steps[0].to], ["$529 under budget after 1 round.", "$871 (within budget)"]);
same("a round that costs more says so", whatChanged([{ ...oneRound[0], saves: -20 }], redEye)?.steps[0].saves, "Costs $20 more");
const otherTrip = { ...redEye, tripId: "t2", hotel: { ...redEye.hotel, id: "h999" } };
same("other trips and runs without revisions show nothing", [whatChanged(rounds, otherTrip), whatChanged(undefined, redEye), whatChanged([], redEye)], [null, null, null]);
const original = { ...redEye, tripId: "t2", flight: { ...redEye.flight, id: "f001" }, hotel: { ...redEye.hotel, id: "h002" } };
same("the trip the rounds started from points to the revised one", revisedInto(rounds, original, [redEye, original]), "t1");
same(
  "no pointer on the revised trip, other trips, or when the revised one isn't shown",
  [revisedInto(rounds, redEye, [redEye, original]), revisedInto(rounds, otherTrip, [redEye, otherTrip]), revisedInto(rounds, original, [original]), revisedInto(undefined, original, [original])],
  [null, null, null, null],
);
const gapEntry = entry("budgetGap", JSON.stringify({ gap: 866, options: [{ fits: false }], round: 1, roundsLeft: 1 }));
same("budgetGap names its round", traceSummary(gapEntry), "Round 1 of 2: over budget by $866; no option fits");
const closing = entry("presentTrips", JSON.stringify({ trips: [{ relaxedPreference: "nonstop" }, {}], revision: { round: 2, changes: "flight: nonstop → 2 stops (Delta); same hotel" } }));
same(
  "the presentTrips that ends a round says what changed",
  traceSummary(closing),
  "2 trips ranked and totaled, 1 relaxes a preference · ends round 2: flight: nonstop → 2 stops (Delta); same hotel",
);
const refused = entry("budgetGap", "Revision limit reached: this run has used its 2 rounds of budgetGap and presentTrips. Stop revising. If it isn't...", true);
same("a refused third round reads as the limit", traceSummary(refused), "Revision limit reached (2 rounds): stopped revising");
same(
  "only the steps that start or end a round get a round badge",
  [traceRound(gapEntry), traceRound(closing), traceRound(refused), traceRound(entry("presentTrips", JSON.stringify({ trips: [] }))), traceRound(entry("budgetGap", "{}"))],
  [1, 2, null, null, null],
);

same(
  "two relaxed trips read as plural",
  traceSummary(entry("presentTrips", JSON.stringify({ trips: [{ relaxedPreference: "nonstop" }, { relaxedPreference: "downtown" }] }))),
  "2 trips ranked and totaled, 2 relax a preference",
);
same("a recorded request names what's missing", traceSummary(entry("recordRequest", '{"recorded":true,"missing":["budget"]}')), "Recorded the request; missing budget");
same("an error shows its first line", traceSummary(entry("searchFlights", "No flights.\nTry again.", true)), "No flights.");
same("arguments are pretty-printed", traceArgs({ ...entry("x", ""), args: '{"a":1}' }), '{\n  "a": 1\n}');
same("invalid arguments are shown as sent", traceArgs({ ...entry("x", ""), args: "{oops" }), "{oops");

same("the return at the included fare is included", returnPriceLabel({ price: 421 }, 421), { text: "Included in your total", included: true });
same("a dearer return shows the extra per person", returnPriceLabel({ price: 472 }, 421), { text: "+$51 per person", included: false });
same("a cheaper return says so", returnPriceLabel({ price: 400 }, 421), { text: "$21 less per person", included: false });

// ---- activities ----
type Activity = PublicTrip["activities"][number];
const place = (name: string, over: Partial<Activity> = {}): Activity => ({
  kind: "activity",
  id: `a-${name}`,
  source: "fixture",
  destination: "LAS",
  name,
  type: "Tourist attraction",
  rating: 4.8,
  reviews: 19988,
  latitude: 36.1,
  longitude: -115.1,
  milesFromCenter: 1.4,
  ...over,
});
// 2 travelers x 3 nights at $40 a day.
const withPlaces: PublicTrip = {
  ...redEye,
  activities: [place("Fountains"), place("Strip"), place("Canyon", { priceLevel: "$$" }), place("Museum")],
  totals: { ...redEye.totals, activityAllowance: 240, total: redEye.totals.total + 240 },
};
same("a place reads with its type, rating, reviews, and distance", activityView(place("Fountains")).facts, "Tourist attraction · 4.8 ★ (19,988 reviews) · 1.4 mi from downtown (straight line)");
same("without a distance, the place still reads", activityView(place("Far", { milesFromCenter: undefined })).facts, "Tourist attraction · 4.8 ★ (19,988 reviews)");
same("a price level shows only when Google gave one", [activityView(place("A")).priceLevel, activityView(place("B", { priceLevel: "$$" })).priceLevel], [null, "$$"]);
same("the daily allowance is worked out from the saved total", allowancePerDay(withPlaces), 40);
same("no allowance, no daily amount", allowancePerDay(redEye), null);
same(
  "the cost line says how the allowance adds up",
  costLines(withPlaces).at(-1),
  { label: "Activities", detail: "$40 per person per day × 2 travelers × 3 nights", amount: 240, estimate: true },
);
const placeNotes = assumptions(withPlaces, request);
check(
  "with activities, the assumptions explain the allowance and the saved search",
  placeNotes.some((a) => a === "Activities use an allowance of $40 per person per day, not ticket prices: Google Maps doesn't list prices.") &&
    placeNotes.some((a) => /saved Google Maps search/.test(a)),
);
check("without activities, no allowance assumption", !assumptions(redEye, request).some((a) => /Activities/.test(a)));
same("the row names the first three places and counts the rest", toRowView(withPlaces, request).activities, "Fountains, Strip, Canyon +1 more");
same("a row without activities has no activities line", toRowView(redEye, request).activities, null);
same("a trip saved before activities existed has none", [activitiesOf({ ...redEye, activities: undefined as never }).length, activitySummary({ activities: undefined as never })], [0, null]);
same("the agent steps summarize an activity search", traceSummary(entry("searchActivities", '{"source":"fixture","count":8,"results":[]}')), "8 places found");

// ---- Google's price level for the dates ----
same(
  "a typical level with a range",
  priceLevelView({ lowestPrice: 421, level: "typical", typicalRange: [320, 580] }),
  {
    text: "Typical price for these dates",
    tone: "neutral",
    detail: "Usually $320–$580 per person, round trip",
    source: "Google Flights",
    title: "Google Flights: fares for these dates are typical. Usually $320–$580 per person, round trip.",
  },
);
same("a low level is green", [priceLevelView({ level: "low" })?.text, priceLevelView({ level: "low" })?.tone], ["Low price for these dates", "success"]);
same("a high level is amber", [priceLevelView({ level: "high" })?.text, priceLevelView({ level: "high" })?.tone], ["High price for these dates", "warning"]);
same("without a range there is no detail line", priceLevelView({ level: "typical" })?.detail, null);
same("without a level there is no badge", priceLevelView({ lowestPrice: 421, typicalRange: [320, 580] }), null);
same("without insights there is no badge", priceLevelView(undefined), null);
same("a sample-data trip's row has no price level", toRowView(redEye, request).priceLevel, null);
same(
  "a Google trip's row carries its price level",
  toRowView({ ...redEye, flight: { ...redEye.flight, source: "fixture", priceInsights: { level: "high", typicalRange: [300, 630] } } }, request).priceLevel?.text,
  "High price for these dates",
);

// ---- which trips a run shows (adversarial review #8) ----
const shown = (status: PublicRun["status"], trips: PublicTrip[] | null) => {
  const { trips: list, unconfirmed } = shownTrips({ status, trips });
  return { count: list.length, unconfirmed };
};
same("a finished run shows its trips", shown("done", [redEye]), { count: 1, unconfirmed: false });
same("a run that stopped early after choosing trips shows them, unconfirmed", shown("stopped_early", [redEye]), { count: 1, unconfirmed: true });
same("a run that stopped early without trips shows none", shown("stopped_early", null), { count: 0, unconfirmed: false });
same("a failed run shows no trips", shown("error", [redEye]), { count: 0, unconfirmed: false });
same("a run waiting for an answer shows no trips", shown("needs_input", [redEye]), { count: 0, unconfirmed: false });

const runFor = (returns: PublicRun["returns"]) => ({ returns }) as PublicRun;
same("sample and fixture flights load their returns on open", returnMode(runFor(undefined), redEye), "auto");
same(
  "a live flight waits for a click",
  returnMode(runFor(undefined), { ...redEye, flight: { ...redEye.flight, source: "serpapi" } }),
  "click",
);
same(
  "saved returns are shown straight away",
  returnMode(runFor({ t1: { flightId: "f022", source: "serpapi", options: [] } }), { ...redEye, flight: { ...redEye.flight, source: "serpapi" } }),
  "saved",
);

// ---- weather strip ----
const lastYearDay = { date: "2026-12-11", basis: "last year" as const, highF: 54.6, lowF: 44.4, rainInches: 0.583, conditions: "Rain" };
const forecastDay = { date: "2026-11-06", basis: "forecast" as const, highF: 54.2, lowF: 45.9, rainChance: 88, conditions: "Light drizzle" };
const pastWeather = {
  basis: "last year's actuals for the same dates" as const,
  days: [lastYearDay, { ...lastYearDay, date: "2026-12-12", highF: 57.9, rainInches: 0, conditions: "Overcast" }],
  summary: "Highs 55–58°F, lows 44°F; rain on 1 of 2 days last year",
  source: "open-meteo" as const,
  fetchedAt: 0,
};
const past = weatherView(pastWeather);
check("last year's actuals are labelled, with the reason", past.kind === "days" && past.heading === "Last year's actuals for these dates" && /same dates last year/.test(past.note ?? ""));
if (past.kind === "days") {
  same("a last-year day shows rainfall", [past.days[0].rain, past.days[1].rain], ["0.58 in", "Dry"]);
  same("dates and temperatures are short", [past.days[0].weekday, past.days[0].day, past.days[0].high, past.days[0].low], ["Fri", "Dec 11", "55°", "44°"]);
  check(
    "screen readers hear the whole day, including that it's last year's",
    past.days[0].label === "Friday, December 11: Rain, high 55°F, low 44°F, 0.58 inches of rain, last year's actuals for this date",
    past.days[0].label,
  );
  check("cards aren't tagged one by one unless the range is mixed", !past.mixed);
}
const soon = weatherView({ ...pastWeather, basis: "forecast", days: [forecastDay] });
check("a forecast is labelled Forecast, with no note", soon.kind === "days" && soon.heading === "Forecast" && soon.note === null);
same("a forecast day shows its chance of rain", soon.kind === "days" && soon.days[0].rain, "88% rain");
const both = weatherView({ ...pastWeather, basis: "mixed", days: [forecastDay, lastYearDay] });
check("a mixed range says so and tags each card", both.kind === "days" && both.mixed && both.days.map((d) => d.tag).join() === "Forecast,Last year");
same("unavailable weather keeps its reason", weatherView({ unavailable: true, reason: "Open-Meteo didn't answer." }), {
  kind: "unavailable",
  reason: "Open-Meteo didn't answer.",
});
same("runs saved before weather show nothing", weatherView(null), { kind: "none" });
same(
  "conditions pick an icon",
  ["Clear", "Mostly clear", "Partly cloudy", "Overcast", "Fog", "Light drizzle", "Rain showers", "Snow", "Thunderstorm", "Unknown"].map(iconFor),
  ["sun", "sun", "partly", "cloud", "fog", "rain", "rain", "snow", "storm", "unknown"],
);
same("a row's weather hint is the range of highs", weatherHint(pastWeather), "55–58°F");
same("no hint without weather", [weatherHint(null), weatherHint({ unavailable: true, reason: "x" })], [null, null]);
same("rows say Highs before the range", toRowView({ ...redEye, weather: pastWeather }, request).weather, "Highs 55–58°F");

// ---- data freshness ----
const NOW = Date.parse("2026-11-04T12:00:00Z");
const H = 60 * 60 * 1000;
same("ages read naturally", [ago(20_000), ago(12 * 60_000), ago(3 * H), ago(50 * H)], ["just now", "12m ago", "3h ago", "2d ago"]);
same("sample data says so", freshness("mock", undefined, undefined, NOW).label, "Sample data");
same("a saved fixture is a saved search", freshness("fixture", undefined, undefined, NOW).label, "Saved search");
same("a cache hit is never Live", freshness("serpapi", "hit", NOW - 3 * H, NOW).label, "Cached 3h ago");
same("a cache hit from minutes ago still says cached", freshness("serpapi", "hit", NOW - 60_000, NOW).label, "Cached 1m ago");
same("a fresh fetch is Live", freshness("serpapi", "miss", NOW - 60_000, NOW), {
  label: "Live",
  tone: "success",
  title: "Fetched from Google at 2026-11-04T11:59:00.000Z.",
});
same("an old fetch says when, not Live", freshness("serpapi", "miss", NOW - 5 * H, NOW).label, "Fetched 5h ago");
same("weather names Open-Meteo and the basis", [weatherFreshness("forecast").label, weatherFreshness("last year's actuals for the same dates").label], [
  "Open-Meteo · forecast",
  "Open-Meteo · last year",
]);
same("trace steps show their source", traceSource('{"source":"fixture","count":8}')?.label, "Saved search");
same("trace steps without a source show none", traceSource('{"recorded":true}'), null);
same("rows badge the flight and hotel", Object.values(toRowView(redEye, request, undefined, NOW).sources).map((f) => f.label), ["Sample data", "Sample data"]);

// ---- day by day (Issue 055) ----
same("a place with Google categories shows two of them instead of its type", activityView(place("Glass", { categories: ["Art museum", "Garden", "Museum"] })).facts.split(" · ")[0], "Art museum, Garden");
const planned: PublicTrip = {
  ...withPlaces,
  weather: pastWeather,
  dayPlan: [
    { date: "2026-12-11", activityIds: [withPlaces.activities[0].id], rainyDay: place("Museum", { id: "a-las-09", categories: ["Museum"] }) },
    { date: "2026-12-12", activityIds: [withPlaces.activities[1].id, withPlaces.activities[2].id] },
    { date: "2026-12-13", activityIds: [withPlaces.activities[3].id] },
  ],
};
const plan = dayByDay(planned);
same(
  "each day has its heading, that date's weather, its places in order and the rainy-day place",
  plan?.map((d) => [d.heading, d.weather, d.places.map((p) => p.name), d.rainy?.name ?? null]),
  [
    ["Fri, Dec 11", "55° / 44° · 0.58 in", ["Fountains"], "Museum"],
    ["Sat, Dec 12", "58° / 44° · Dry", ["Strip", "Canyon"], null],
    ["Sun, Dec 13", null, ["Museum"], null],
  ],
);
same("the rainy-day place says what kind of place it is", plan?.[0].rainy, { name: "Museum", kind: "Museum" });
same("a day that rained last year is marked; a dry day and one without weather aren't", plan?.map((d) => d.wet), ["Rained last year", null, null]);
const forecastPlan = dayByDay({ ...planned, weather: { ...pastWeather, basis: "forecast", days: [{ ...forecastDay, date: "2026-12-11" }, { ...forecastDay, date: "2026-12-12", rainChance: 20 }] } });
same("a forecast of 50% or more reads as rain likely", forecastPlan?.slice(0, 2).map((d) => [d.weather?.split(" · ")[1], d.wet]), [["88% rain", "Rain likely"], ["20% rain", null]]);
same("trips without a day plan keep the plain list", [dayByDay(withPlaces), dayByDay({ ...withPlaces, dayPlan: [] })], [null, null]);

console.log(failures ? `\n${failures} check(s) failed` : "\nAll results checks passed");
process.exit(failures ? 1 : 0);
