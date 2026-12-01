// Run with: npx tsx mcp-server/test-validate.ts
// No API calls: validateItinerary is a pure function, checked here with hand-made flight and hotel records.
import type { HotelRecord } from "./lib/data";
import type { FlightRecord } from "./lib/flightProviders";
import { describeViolations, validateItinerary, type ItineraryRequest, type ViolationCode } from "./lib/validateItinerary";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

const flight = (over: Partial<FlightRecord> = {}): FlightRecord => ({
  kind: "flight",
  id: "f1",
  source: "mock",
  tripType: "round trip",
  origin: "HNL",
  destination: "SEA",
  departDate: "2026-12-11",
  returnDate: "2026-12-15",
  stops: 0,
  segments: [],
  layovers: [],
  redEye: false,
  price: 400,
  ...over,
});
const hotel = (over: Partial<HotelRecord> = {}): HotelRecord => ({
  kind: "hotel",
  id: "h1",
  source: "mock",
  destination: "SEA",
  name: "Inn",
  city: "Seattle",
  pricePerNight: 100,
  milesToAirport: 10,
  checkIn: "2026-12-11",
  checkOut: "2026-12-15",
  nights: 4,
  guests: 2,
  stayTotal: 400,
  ...over,
});
const request: ItineraryRequest = {
  travelers: 2,
  budget: 2000,
  departDate: "2026-12-11",
  returnDate: "2026-12-15",
  originCodes: ["HNL"],
  destinationCodes: [["SEA", "BFI", "PAE"]],
};
const plan = (trips = [{ flight: flight(), hotel: hotel() }], over: { budget?: number; travelers?: number } = {}) => ({
  budget: 2000,
  travelers: 2,
  trips,
  ...over,
});
const codes = (r: ReturnType<typeof validateItinerary>) => r.violations.map((v) => v.code).join();

// ---- a plan that matches the request passes ----
const good = validateItinerary(plan(), request);
check("a plan that matches the request passes", good.ok && good.violations.length === 0, JSON.stringify(good));

// ---- each problem has its own code, message and fix hint ----
const cases: [string, ReturnType<typeof plan>, ViolationCode, RegExp][] = [
  ["travelers differ from the request", plan(undefined, { travelers: 3 }), "TRAVELERS_MISMATCH", /recorded request says 2/],
  ["budget differs from the request", plan(undefined, { budget: 2500 }), "BUDGET_MISMATCH", /recorded request says 2000/],
  ["flight searched for other dates", plan([{ flight: flight({ departDate: "2026-12-10" }), hotel: hotel() }]), "FLIGHT_DATES", /was searched for 2026-12-10/],
  ["hotel searched for other dates", plan([{ flight: flight(), hotel: hotel({ checkOut: "2026-12-16" }) }]), "HOTEL_DATES", /to 2026-12-16, but the request is/],
  ["flight and hotel in different places", plan([{ flight: flight(), hotel: hotel({ destination: "PDX" }) }]), "DESTINATION_PAIRING", /goes to SEA but hotel h1 is in PDX/],
  ["the same package twice", plan([{ flight: flight(), hotel: hotel() }, { flight: flight(), hotel: hotel() }]), "DUPLICATE_PACKAGE", /repeats flight f1 with hotel h1/],
  ["hotel searched for 1 guest on a 2-person trip", plan([{ flight: flight(), hotel: hotel({ guests: 1 }) }]), "HOTEL_GUESTS", /searched for 1 guest, but the trip is for 2 travelers/],
  ["flight from another city than the recorded origin", plan([{ flight: flight({ origin: "OGG" }), hotel: hotel() }]), "ORIGIN_MISMATCH", /leaves from OGG, but the recorded origin is HNL/],
  [
    "flight to a place that isn't a recorded destination",
    plan([{ flight: flight({ destination: "LAS" }), hotel: hotel({ destination: "LAS" }) }]),
    "DESTINATION_NOT_REQUESTED",
    /goes to LAS, which isn't a recorded destination \(SEA, BFI or PAE\)/,
  ],
];
for (const [label, p, code, pattern] of cases) {
  const r = validateItinerary(p, request);
  const v = r.violations.find((x) => x.code === code);
  check(`${code}: ${label}`, !r.ok && codes(r) === code && Boolean(v && pattern.test(v.message) && v.fixHint), JSON.stringify(r.violations));
}
check(
  "the guest fix hint says how many travelers to search for",
  validateItinerary(plan([{ flight: flight(), hotel: hotel({ guests: 1 }) }]), request).violations[0]?.fixHint === "Search hotels again with travelers: 2.",
);

// ---- every problem is reported at once, in one readable error ----
const many = validateItinerary(plan([{ flight: flight({ origin: "OGG" }), hotel: hotel({ guests: 1, destination: "PDX" }) }], { travelers: 2 }), request);
check("several problems come back together", codes(many) === "DESTINATION_PAIRING,HOTEL_GUESTS,ORIGIN_MISMATCH", codes(many));
const text = describeViolations(many.violations);
check(
  "the error names the count, one line per problem, each with its fix",
  /^validateItinerary found 3 problems/.test(text) && text.split("\n").length === 4 && (text.match(/ Fix: /g) ?? []).length === 3,
  text,
);

// ---- what can't be verified is skipped, not failed ----
check("a hotel saved before guests were recorded isn't failed", validateItinerary(plan([{ flight: flight(), hotel: hotel({ guests: undefined }) }]), request).ok);
check("an origin the lookup couldn't resolve isn't failed", validateItinerary(plan([{ flight: flight({ origin: "OGG" }), hotel: hotel() }]), { ...request, originCodes: [] }).ok);
check(
  "an unresolved destination skips the destination check",
  validateItinerary(plan([{ flight: flight({ destination: "LAS" }), hotel: hotel({ destination: "LAS" }) }]), { ...request, destinationCodes: [["SEA"], []] }).ok,
);
check("any of a city's airports counts as the destination (BFI for Seattle)", validateItinerary(plan([{ flight: flight({ destination: "BFI" }), hotel: hotel({ destination: "BFI" }) }]), request).ok);
check("without a recorded request, only the plan's own consistency is checked", validateItinerary(plan([{ flight: flight({ origin: "OGG", departDate: "2027-01-01" }), hotel: hotel() }])).ok);
check("an open budget (null) is never a mismatch", validateItinerary(plan(undefined, { budget: 9999 }), { ...request, budget: null }).ok);

console.log(failures ? `\n${failures} check(s) failed` : "\nAll validateItinerary checks passed");
process.exit(failures ? 1 : 0);
