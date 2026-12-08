// Run with: npx tsx lib/test-calendar.ts
// No network or LLM: checks the calendar (.ics) export built from saved trips, parsed back with ical.js, and the
// calendar route on a run made from the saved Seattle Dec 11-15 fixture by a scripted fake LLM.
// Hawaii time, where a UTC slip would move dates; the export must not depend on the server's zone.
process.env.TZ = "Pacific/Honolulu";
process.env.SMARTTRIP_WEATHER = "fixture";

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ICAL from "ical.js";
import { GET } from "../app/api/run/[runId]/trips/[tripId]/calendar/route";
import { fakeLlm, type FakeTurn } from "../agent/fakeLlm";
import { getReturnFlights } from "../agent/runReturns";
import { getRun, publicRun, type SavedRun } from "../agent/runStore";
import { prepareRun, runStream } from "../agent/runService";
import type { ReturnFlights, ReturnOption } from "../mcp-server/lib/returnFlights";
import { zoneAt, zonesFor } from "./airportZone";
import { calendarFileName, escapeText, foldLine, localToUtc, tripCalendar, type ZoneOf } from "./calendar";
import type { PublicTrip } from "./tripRow";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}
const same = (name: string, actual: unknown, expected: unknown) =>
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

const H = 3_600_000;
/** A local "YYYY-MM-DD" and "HH:MM" at a fixed UTC offset in hours (e.g. -10 for Honolulu), as an ISO instant. */
const at = (date: string, time: string, offset: number) => new Date(Date.parse(`${date}T${time}:00Z`) - offset * H).toISOString();

type Parsed = { summary: string; description: string; location: string | null; allDay: boolean; start: string; end: string };
/** Parses .ics text with ical.js: throws if it isn't valid iCalendar. */
function parse(text: string): Parsed[] {
  const calendar = new ICAL.Component(ICAL.parse(text));
  return calendar.getAllSubcomponents("vevent").map((v) => {
    const e = new ICAL.Event(v);
    const allDay = e.startDate.isDate;
    return {
      summary: e.summary,
      description: e.description,
      location: e.location ?? null,
      allDay,
      start: allDay ? e.startDate.toString() : e.startDate.toJSDate().toISOString(),
      end: allDay ? e.endDate.toString() : e.endDate.toJSDate().toISOString(),
    };
  });
}
const find = (events: Parsed[], prefix: string) => events.find((e) => e.summary.startsWith(prefix));

const ZONES: Record<string, string> = { HNL: "Pacific/Honolulu", SEA: "America/Los_Angeles", SFO: "America/Los_Angeles", NRT: "Asia/Tokyo" };
const zoneOf: ZoneOf = (code) => ZONES[code];
const NOW = new Date("2026-12-01T00:00:00Z");

/** A saved trip with only the fields the export reads. */
function makeTrip(flight: Partial<PublicTrip["flight"]> = {}, extra: Partial<PublicTrip> = {}): PublicTrip {
  return {
    tripId: "t1",
    destination: "SEA",
    travelers: 2,
    activities: [],
    flight: {
      origin: "HNL",
      destination: "SEA",
      departDate: "2026-12-11",
      departTime: "08:00",
      arriveDate: "2026-12-11",
      arriveTime: "15:52",
      returnDate: "2026-12-15",
      stops: 0,
      segments: [],
      layovers: [],
      airline: "Alaska",
      flightNumber: "AS 842",
      price: 520,
      ...flight,
    },
    hotel: { name: "Pine Street Inn", city: "Seattle", area: "Downtown", checkIn: "2026-12-11", checkOut: "2026-12-15", nights: 4 },
    ...extra,
  } as unknown as PublicTrip;
}
const calendar = (trip: PublicTrip, returns: ReturnFlights | null = null) =>
  tripCalendar({ runId: "r1", trip, returns, returnDate: "2026-12-15", place: "Seattle", zoneOf, now: NOW });

// ---- time zones ----
same("Honolulu 8:00 AM is 18:00 UTC", localToUtc("2026-12-11", "08:00", "Pacific/Honolulu")?.toISOString(), "2026-12-11T18:00:00.000Z");
same("Seattle 6:28 PM in December is 02:28 UTC the next day", localToUtc("2026-12-11", "18:28", "America/Los_Angeles")?.toISOString(), "2026-12-12T02:28:00.000Z");
same("Seattle in July uses daylight time (UTC-7)", localToUtc("2026-07-01", "12:00", "America/Los_Angeles")?.toISOString(), "2026-07-01T19:00:00.000Z");
same("the hour after the spring change uses the new offset", localToUtc("2026-03-08", "03:30", "America/Los_Angeles")?.toISOString(), "2026-03-08T10:30:00.000Z");
same("an unknown zone gives no time", localToUtc("2026-12-11", "08:00", "Not/AZone"), null);
same("a malformed time gives no time", localToUtc("2026-12-11", "8am", "Pacific/Honolulu"), null);
same("Honolulu's coordinates are in Pacific/Honolulu", zoneAt(21.3187, -157.9224), "Pacific/Honolulu");
same("Seattle-Tacoma's coordinates are in America/Los_Angeles", zoneAt(47.4502, -122.3088), "America/Los_Angeles");

// ---- text rules ----
same("commas, semicolons, backslashes and newlines are escaped", escapeText("a,b;c\\d\ne"), "a\\,b\\;c\\\\d\\ne");
const long = `DESCRIPTION:${"x".repeat(200)}`;
const folded = foldLine(long);
check("long lines fold to at most 75 bytes", folded.every((l) => new TextEncoder().encode(l).length <= 75));
check("continuation lines start with a space and unfold to the original", folded.slice(1).every((l) => l.startsWith(" ")) && folded.map((l, i) => (i ? l.slice(1) : l)).join("") === long);
const arrows = foldLine(`SUMMARY:${"→".repeat(60)}`);
check(
  "folding never splits a multi-byte character",
  arrows.every((l) => new TextEncoder().encode(l).length <= 75) && arrows.map((l, i) => (i ? l.slice(1) : l)).join("") === `SUMMARY:${"→".repeat(60)}`,
);

// ---- a simple nonstop trip ----
const simpleText = calendar(makeTrip());
const simple = parse(simpleText);
check("lines end with CRLF", simpleText.split("\r\n").length > 5 && !/[^\r]\n/.test(simpleText));
check("every line is at most 75 bytes", simpleText.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75));
same("a trip without fetched returns has the outbound flight and the hotel", simple.map((e) => e.summary), ["Outbound flight HNL → SEA (AS 842)", "Hotel: Pine Street Inn"]);
const out = find(simple, "Outbound")!;
same("the outbound flight starts at Honolulu time", out.start, at("2026-12-11", "08:00", -10));
same("and ends at Seattle time (5h 52m, not 7h 52m)", out.end, at("2026-12-11", "15:52", -8));
check("the flight says local times and stops", /Nonstop/.test(out.description) && /8:00 AM \(HNL time\)/.test(out.description), out.description);
const hotel = find(simple, "Hotel")!;
same("the hotel is all-day from check-in through check-out day", [hotel.allDay, hotel.start, hotel.end], [true, "2026-12-11", "2026-12-16"]);
same("the hotel's location names it and its area", hotel.location, "Pine Street Inn, Downtown, Seattle");
check("a trip without activities lists no places", !/Places to visit/.test(hotel.description));
check(
  "flights show as busy, the all-day stay as free",
  /SUMMARY:Outbound[^]*?TRANSP:OPAQUE/.test(simpleText) && /SUMMARY:Hotel[^]*?TRANSP:TRANSPARENT/.test(simpleText),
);

// ---- red-eye, date line, connections ----
const redEye = find(parse(calendar(makeTrip({ departTime: "22:30", arriveDate: "2026-12-12", arriveTime: "06:20" }))), "Outbound")!;
same("a red-eye lands the next morning (5h 50m)", [redEye.start, redEye.end], [at("2026-12-11", "22:30", -10), at("2026-12-12", "06:20", -8)]);
const tokyo = find(parse(calendar(makeTrip({ destination: "NRT", departTime: "13:00", arriveDate: "2026-12-12", arriveTime: "17:30" }, { destination: "NRT" }))), "Outbound")!;
same("a flight across the date line converts both ends (9h 30m)", [tokyo.start, tokyo.end], [at("2026-12-11", "13:00", -10), at("2026-12-12", "17:30", 9)]);
const connection = makeTrip({
  stops: 1,
  arriveTime: "18:28",
  flightNumber: "UA 373 / UA 2279",
  segments: [
    { airline: "United", flightNumber: "UA 373", from: "HNL", to: "SFO", departAt: "2026-12-11 08:00", arriveAt: "2026-12-11 15:17" },
    { airline: "United", flightNumber: "UA 2279", from: "SFO", to: "SEA", departAt: "2026-12-11 16:12", arriveAt: "2026-12-11 18:28" },
  ],
  layovers: [{ airport: "SFO", minutes: 55 }],
});
const oneStop = find(parse(calendar(connection)), "Outbound")!;
same("a connection spans first departure to last arrival", [oneStop.start, oneStop.end], [at("2026-12-11", "08:00", -10), at("2026-12-11", "18:28", -8)]);
check(
  "a connection lists each flight and the layover",
  /UA 373: HNL 08:00 → SFO 15:17/.test(oneStop.description) && /UA 2279: SFO 16:12 → SEA 18:28/.test(oneStop.description) && /Change planes at SFO \(55m\)/.test(oneStop.description),
  oneStop.description,
);

// ---- what can't be timed becomes all-day ----
const noTimes = find(parse(calendar(makeTrip({ departTime: undefined, arriveTime: undefined, arriveDate: undefined }))), "Outbound")!;
same("a flight without times is all-day on its date", [noTimes.allDay, noTimes.start], [true, "2026-12-11"]);
const unknownZone = find(parse(tripCalendar({ runId: "r1", trip: makeTrip(), returns: null, returnDate: "2026-12-15", place: "Seattle", zoneOf: () => undefined, now: NOW })), "Outbound")!;
check("a flight whose zones are unknown is all-day and says why", unknownZone.allDay && /time zones are not known/.test(unknownZone.description));
const durationOnly = find(parse(calendar(makeTrip({ arriveDate: undefined, arriveTime: undefined, durationMinutes: 352 }))), "Outbound")!;
same("without an arrival time the duration sets the end", durationOnly.end, at("2026-12-11", "15:52", -8));

// ---- return flights ----
const returnOption = (price: number): ReturnOption =>
  ({ kind: "flight", id: `r-${price}`, source: "fixture", tripType: "round trip", origin: "SEA", destination: "HNL", departDate: "2026-12-15", returnDate: "2026-12-15", departTime: "09:15", arriveDate: "2026-12-15", arriveTime: "13:05", stops: 0, segments: [], layovers: [], redEye: false, airline: "Alaska", flightNumber: "AS 841", price }) as ReturnOption;
const withReturn = parse(calendar(makeTrip(), { flightId: "f1", source: "fixture", options: [returnOption(520), returnOption(600)] }));
const back = find(withReturn, "Return")!;
same("fetched returns add the one included in the fare", [back.summary, back.start, back.end], ["Return flight SEA → HNL (AS 841)", at("2026-12-15", "09:15", -8), at("2026-12-15", "13:05", -10)]);
const noneIncluded = find(parse(calendar(makeTrip(), { flightId: "f1", source: "fixture", options: [returnOption(600)] })), "Return")!;
same("returns with none included are an all-day reminder on the return date", [noneIncluded.summary, noneIncluded.allDay, noneIncluded.start], ["Return flight SEA → HNL (not chosen yet)", true, "2026-12-15"]);

// ---- activities and awkward text ----
const tricky = makeTrip({}, {
  activities: [
    { name: "Pike Place Market", address: "85 Pike St, Seattle, WA 98101" },
    { name: "Kerry Park" },
  ] as PublicTrip["activities"],
});
(tricky.hotel as { name: string }).name = "Inn; Suites, Lake\nUnion \\ Annex";
const trickyHotel = find(parse(calendar(tricky)), "Hotel")!;
same("a hotel name with ; , newline and \\ survives the round trip", trickyHotel.summary, "Hotel: Inn; Suites, Lake\nUnion \\ Annex");
check("activities are listed with addresses on the hotel stay", /Places to visit \(not scheduled\):\n- Pike Place Market, 85 Pike St, Seattle, WA 98101\n- Kerry Park/.test(trickyHotel.description), trickyHotel.description);
same("the file is named after the destination and date", calendarFileName(makeTrip()), "smarttrip-sea-2026-12-11.ics");

// ---- the route, on a run from the saved Seattle fixture ----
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

async function fixtureRun(): Promise<SavedRun> {
  process.env.FLIGHT_PROVIDER = "fixture";
  process.env.HOTEL_PROVIDER = "mock";
  const turns: FakeTurn[] = [
    { calls: [{ name: "recordRequest", args: request }] },
    {
      calls: [
        { name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2026-12-11", returnDate: "2026-12-15" } },
        { name: "searchHotels", args: { destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15" } },
      ],
    },
    { calls: [{ name: "presentTrips", args: { budget: 2000, travelers: 1, trips: [{ flightId: "f-1444-01", hotelId: "h002", reason: "Cheapest fare." }] } }] },
    { text: "Done." },
  ];
  const text = await new Response(runStream(await prepareRun({ message: "HNL to SEA Dec 11-15, $2,000" }), { llm: fakeLlm(turns) })).text();
  const runId = (JSON.parse(text.split("\n")[0]) as { runId: string }).runId;
  const run = await getRun(runId);
  if (!run?.trips?.length) throw new Error(`The fixture run has no trips: ${text}`);
  return run;
}

const get = (runId: string, tripId: string) =>
  GET(new Request("http://localhost/x"), { params: Promise.resolve({ runId, tripId }) });

async function main() {
  process.env.SMARTTRIP_RUNS_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-calendar-"));
  process.env.SMARTTRIP_CACHE_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-cache-"));

  const zones = await zonesFor(["hnl", "SEA", "XXX"]);
  same("airport codes look up their zones; unknown codes have none", [zones("HNL"), zones("sea"), zones("XXX")], ["Pacific/Honolulu", "America/Los_Angeles", undefined]);

  const run = await fixtureRun();
  const trip = publicRun(run).trips![0];
  const first = await get(run.runId, trip.tripId);
  same("the route answers with a calendar file to download", [first.status, first.headers.get("content-type"), first.headers.get("content-disposition")], [
    200,
    "text/calendar; charset=utf-8",
    'attachment; filename="smarttrip-sea-2026-12-11.ics"',
  ]);
  const before = parse(await first.text());
  const outbound = find(before, "Outbound")!;
  const f = trip.flight;
  same(
    "the saved flight's times are converted from Honolulu and Seattle time",
    [outbound?.start, outbound?.end],
    [at(f.departDate, f.departTime!, -10), at(f.arriveDate!, f.arriveTime!, -8)],
  );
  check("before returns are fetched there is no return event", !find(before, "Return"));

  await getReturnFlights(run, trip.tripId);
  const after = parse(await (await get(run.runId, trip.tripId)).text());
  const back = find(after, "Return");
  check("after returns are fetched the included return flight is added", Boolean(back && !back.allDay && back.summary.startsWith("Return flight SEA → HNL")), JSON.stringify(back));

  same("an unknown trip is 404", (await get(run.runId, "nope")).status, 404);
  same("an unknown run is 404", (await get("00000000-0000-4000-8000-00000000dead", trip.tripId)).status, 404);

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll calendar checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
