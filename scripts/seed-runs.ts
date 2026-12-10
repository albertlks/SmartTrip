// Run with: npm run seed:runs
// Saves example runs to data/runs/ (gitignored) so the results pages can be built and checked without the LLM
// gateway or SerpApi. Each run goes through the real agent loop and tools, driven by a scripted fake LLM, so its
// trips and trace look like a live run's. Ids are fixed, so the URLs stay the same each time you seed.
import { unlink } from "node:fs/promises";
import path from "node:path";
import OpenAI from "openai";
import { fakeLlm, type FakeTurn } from "../agent/fakeLlm";
import { getRun, saveRun } from "../agent/runStore";
import { prepareRun, runStream, type RunEvent } from "../agent/runService";
import { findFlights } from "../mcp-server/lib/flightProviders";
import { findActivities } from "../mcp-server/lib/activityProviders";
import { findHotels } from "../mcp-server/lib/hotelProviders";
import { projectRoot } from "../mcp-server/lib/projectRoot";
import { newRunContext } from "../mcp-server/lib/runContext";

// Weather comes from saved Open-Meteo fixtures, so presentTrips makes no network calls.
process.env.SMARTTRIP_WEATHER = "fixture";

type Seed = {
  id: string;
  title: string;
  message: string;
  turns: FakeTurn[] | "unreachable";
  /** Data sources for searchFlights and searchHotels in this run. */
  flights?: "mock" | "fixture";
  hotels?: "mock" | "fixture";
  /** Activities come only from saved searches (there are no sample activities). */
  activities?: "fixture";
  /** "Today" for the run, so the saved fixture's dates still count as future. */
  today?: string;
  /** The seeded run this one refines (its number), continuing that conversation. */
  parent?: number;
  /** AGENT_MAX_STEPS for this run only, to seed a run that stops early. */
  maxSteps?: number;
};

const seedId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// "Today" for the Seattle Dec 11-15 seeds. Weather uses the forecast for days up to 16 days ahead, and no forecast is
// saved for those dates, so from late November the trips showed "Weather not found". From this date, Dec 11-15 is
// beyond the forecast window and uses last year's actual weather, which is saved (and labelled as such on screen).
const SEATTLE_DEC_TODAY = "2026-11-20";

const request = (r: Record<string, unknown>) => ({
  destinationsFromIdeas: false,
  travelersDefaulted: false,
  preferences: [],
  question: null,
  ...r,
});

/** The ids the fixture search gives, so the scripted LLM can pick a nonstop, a 1-stop, and a 2-stop flight. */
async function fixtureFlightIds(): Promise<{ nonstop: string; oneStop: string; twoStop: string }> {
  process.env.FLIGHT_PROVIDER = "fixture";
  const { results } = await findFlights("HNL", "SEA", "2026-10-21", "2026-10-27", newRunContext());
  const pick = (stops: number) => {
    const found = results.find((r) => r.stops === stops && (stops === 0 || r.layovers.length > 0));
    if (!found) throw new Error(`The saved fixture has no ${stops}-stop flight with layover details.`);
    return found.id;
  };
  return { nonstop: pick(0), oneStop: pick(1), twoStop: pick(2) };
}

/** The ids the saved Google Hotels search gives (Seattle, Dec 11-15, 2 guests), cheapest first. */
async function fixtureHotelIds(): Promise<string[]> {
  process.env.HOTEL_PROVIDER = "fixture";
  const search = { destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15", travelers: 2, sort: "price" as const };
  return (await findHotels(search, newRunContext())).results.map((h) => h.id);
}

/** The ids the saved Google Maps search gives (things to do in Seattle), best first. */
async function fixtureActivityIds(): Promise<string[]> {
  process.env.ACTIVITY_PROVIDER = "fixture";
  return (await findActivities({ destination: "SEA", query: "things to do" }, newRunContext())).results.map((a) => a.id);
}

async function seeds(): Promise<Seed[]> {
  const fixture = await fixtureFlightIds();
  const liveHotels = await fixtureHotelIds();
  const places = await fixtureActivityIds();
  const sightsPlan = {
    activityIds: [0, 3, 5, 6, 2, 4].map((i) => places[i]),
    dayPlan: [
      { date: "2026-12-12", activityIds: [places[0], places[3]], rainyDayId: places[7] },
      { date: "2026-12-13", activityIds: [places[5], places[6]] },
      { date: "2026-12-14", activityIds: [places[2], places[4]], rainyDayId: places[7] },
    ],
  };
  return [
    {
      id: seedId(1),
      title: "Somewhere warm: three destinations, all within budget",
      message: "2 of us from Honolulu, somewhere warm in mid-January, 5 nights, about $2,500 total.",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["San Diego", "Phoenix", "Las Vegas"],
                destinationsFromIdeas: true,
                departDate: "2027-01-15",
                returnDate: "2027-01-20",
                travelers: 2,
                budget: 2500,
                preferences: ["warm weather"],
              }),
            },
          ],
        },
        {
          calls: ["SAN", "PHX", "LAS"].flatMap((destination) => [
            { name: "searchFlights", args: { origin: "HNL", destination, departDate: "2027-01-15", returnDate: "2027-01-20" } },
            { name: "searchHotels", args: { destination, checkIn: "2027-01-15", checkOut: "2027-01-20", travelers: 2 } },
          ]),
        },
        {
          calls: [
            {
              name: "presentTrips",
              args: {
                budget: 2500,
                travelers: 2,
                trips: [
                  { flightId: "f017", hotelId: "h025", reason: "Nonstop on Hawaiian and a courtyard inn in walkable Old Town." },
                  { flightId: "f019", hotelId: "h028", reason: "Warmest of the three, nonstop, hotel in downtown Phoenix." },
                  { flightId: "f022", hotelId: "h031", reason: "Cheapest package: an overnight nonstop and a downtown hotel." },
                ],
              },
            },
          ],
        },
        { text: "Three warm options, all within your budget. San Diego is the best balance of price and location." },
      ],
    },
    {
      id: seedId(2),
      today: SEATTLE_DEC_TODAY,
      title: "Tight budget: one trip over budget",
      message: "2 of us, Honolulu to Seattle Dec 11-15, $1,900. Nice hotel downtown if possible.",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-12-11",
                returnDate: "2026-12-15",
                travelers: 2,
                budget: 1900,
                preferences: ["downtown hotel"],
              }),
            },
          ],
        },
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
                budget: 1900,
                travelers: 2,
                trips: [
                  { flightId: "f001", hotelId: "h001", reason: "The waterfront hotel you asked for, but it goes over budget." },
                  {
                    flightId: "f007",
                    hotelId: "h003",
                    reason: "Cheapest fare and a hostel room; long layovers.",
                    // h003 is 1.5 mi from downtown, past the 1 mi a "downtown" preference allows (Issue 048).
                    relaxedPreference: { preference: "downtown hotel", how: "hostel 1.5 mi from downtown" },
                  },
                  { flightId: "f005", hotelId: "h002", reason: "Nonstop evening flight and a walkable inn by Pike Place." },
                ],
                assumptions: ["Used SEA, Seattle's main airport."],
              },
            },
          ],
        },
        { text: "Two packages fit your budget; the downtown waterfront hotel goes over." },
      ],
    },
    {
      id: seedId(3),
      title: "Saved SerpApi fixture: nonstop, 1 stop, and 2 stops with layovers",
      message: "Just me, Honolulu to Seattle Oct 21-27, $2,000.",
      flights: "fixture",
      today: "2026-10-01",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-10-21",
                returnDate: "2026-10-27",
                travelers: 1,
                budget: 2000,
              }),
            },
          ],
        },
        {
          calls: [
            { name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2026-10-21", returnDate: "2026-10-27" } },
            { name: "searchHotels", args: { destination: "SEA", checkIn: "2026-10-21", checkOut: "2026-10-27" } },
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
                  { flightId: fixture.nonstop, hotelId: "h002", reason: "Cheapest nonstop and a walkable inn by Pike Place." },
                  { flightId: fixture.oneStop, hotelId: "h008", reason: "One short stop at LAX for less, and a boutique hotel in Fremont." },
                  { flightId: fixture.twoStop, hotelId: "h007", reason: "Two stops via LAX and SFO, with a hotel right downtown." },
                ],
              },
            },
          ],
        },
        { text: "Two packages fit your budget; the 2-stop option goes over." },
      ],
    },
    {
      id: seedId(4),
      title: "Needs input: no budget given",
      message: "Honolulu to Portland Dec 11-14 for one person.",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Portland"],
                departDate: "2026-12-11",
                returnDate: "2026-12-14",
                travelers: 1,
                budget: null,
                question: "What's your total budget for the trip?",
              }),
            },
          ],
        },
      ],
    },
    {
      id: seedId(5),
      title: "Done without trips",
      message: "Honolulu to Eugene Dec 11-14, 2 of us, $300 total.",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Eugene"],
                departDate: "2026-12-11",
                returnDate: "2026-12-14",
                travelers: 2,
                budget: 300,
              }),
            },
          ],
        },
        {
          calls: [
            { name: "searchFlights", args: { origin: "HNL", destination: "EUG", departDate: "2026-12-11", returnDate: "2026-12-14" } },
          ],
        },
        {
          text:
            "I couldn't put together a trip for $300: the cheapest round-trip fare to Eugene is more than that for two people " +
            "before any hotel. Try a higher budget or fewer nights.",
        },
      ],
    },
    {
      id: seedId(7),
      today: SEATTLE_DEC_TODAY,
      title: "Refined from run 2: cheaper hotel",
      message: "cheaper hotel",
      parent: 2,
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-12-11",
                returnDate: "2026-12-15",
                travelers: 2,
                budget: 1900,
                preferences: ["cheaper hotel"],
              }),
            },
          ],
        },
        {
          calls: [
            { name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2026-12-11", returnDate: "2026-12-15" } },
            { name: "searchHotels", args: { destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15", maxPricePerNight: 110, travelers: 2 } },
          ],
        },
        {
          calls: [
            {
              name: "presentTrips",
              args: {
                budget: 1900,
                travelers: 2,
                trips: [
                  { flightId: "f005", hotelId: "h005", reason: "Same nonstop flight, with a cheaper hotel by the airport." },
                  { flightId: "f007", hotelId: "h003", reason: "Cheapest overall: the hostel room and the lowest fare." },
                  { flightId: "f001", hotelId: "h006", reason: "Daytime nonstop and a quiet motel in Lake City." },
                ],
              },
            },
          ],
        },
        { text: "Three packages with cheaper hotels, all within budget." },
      ],
    },
    {
      id: seedId(8),
      today: SEATTLE_DEC_TODAY,
      title: "Dec 11-15 SerpApi fixtures (flights and hotels): trip 1 has saved return flights",
      message: "2 of us, Honolulu to Seattle Dec 11-15, $2,000.",
      flights: "fixture",
      hotels: "fixture",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-12-11",
                returnDate: "2026-12-15",
                travelers: 2,
                budget: 2000,
              }),
            },
          ],
        },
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
                budget: 2000,
                travelers: 2,
                trips: [
                  // Only the cheapest flight (rank 01) has a saved return fixture; the others show the "unavailable" message.
                  { flightId: "f-1444-01", hotelId: liveHotels[0], reason: "Cheapest fare with a short stop in San Francisco, cheapest hotel." },
                  { flightId: "f-1444-06", hotelId: liveHotels[liveHotels.length - 1], reason: "Nonstop morning flight and a better rated hotel." },
                ],
              },
            },
          ],
        },
        { text: "Two packages, both within budget." },
      ],
    },
    {
      id: seedId(9),
      today: SEATTLE_DEC_TODAY,
      title: "Stopped early after choosing trips: shown, marked unconfirmed",
      message: "Just me, Honolulu to Seattle Dec 11-15, $1,500.",
      maxSteps: 5,
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-12-11",
                returnDate: "2026-12-15",
                travelers: 1,
                budget: 1500,
              }),
            },
          ],
        },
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
                budget: 1500,
                travelers: 1,
                trips: [
                  { flightId: "f005", hotelId: "h002", reason: "Nonstop evening flight and a walkable inn by Pike Place." },
                  { flightId: "f007", hotelId: "h003", reason: "Cheapest fare and a hostel room; long layovers." },
                ],
              },
            },
          ],
        },
        // Keeps looking for better hotels until the step limit, as a real run can (repeated: the script ends here).
        { calls: [{ name: "searchHotels", args: { destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15", sort: "rating" } }] },
      ],
    },
    {
      id: seedId(10),
      today: SEATTLE_DEC_TODAY,
      title: "Dec 11-15 saved searches with things to do: price badge, day-by-day sights with rainy-day options, and the allowance",
      message: "2 of us, Honolulu to Seattle Dec 11-15, $2,400 total. We want to see the sights.",
      flights: "fixture",
      hotels: "fixture",
      activities: "fixture",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-12-11",
                returnDate: "2026-12-15",
                travelers: 2,
                budget: 2400,
                preferences: ["see the sights"],
              }),
            },
          ],
        },
        {
          calls: [
            { name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2026-12-11", returnDate: "2026-12-15" } },
            { name: "searchHotels", args: { destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15", travelers: 2 } },
            { name: "searchActivities", args: { destination: "SEA" } },
          ],
        },
        // The activity-planning skill (Issue 055). Both flights land in the evening, so the plan starts on Dec 12. The
        // saved search's places: 0 Kerry Park and 3 Chihuly Garden and Glass (area A), 2 Volunteer Park (C), 4 Gas Works
        // Park (D), 5 Argosy Cruises, 6 Sky View Observatory and 7 the Klondike Gold Rush museum (area E, downtown).
        { calls: [{ name: "loadSkill", args: { name: "activity-planning" } }] },
        {
          calls: [
            {
              name: "presentTrips",
              args: {
                budget: 2400,
                travelers: 2,
                trips: [
                  {
                    flightId: "f-1444-01",
                    hotelId: liveHotels[0],
                    activityIds: sightsPlan.activityIds,
                    reason: "Cheapest fare and hotel, with three days of sights grouped by neighborhood.",
                    dayPlan: sightsPlan.dayPlan,
                  },
                  {
                    flightId: "f-1444-02",
                    hotelId: liveHotels[1],
                    activityIds: sightsPlan.activityIds,
                    reason: "Mid-morning flight and a different hotel, with the same three days of sights.",
                    dayPlan: sightsPlan.dayPlan,
                  },
                ],
                assumptions: ['Took "see the sights" to mean the best-rated places to visit in a Google Maps search for Seattle.'],
              },
            },
          ],
        },
        { text: "Both trips fit your budget, with three days of sights planned day by day and indoor options for rain." },
      ],
    },
    {
      // The over-budget-revision skill (Issues 050 to 052): the nonstop is over budget, the agent loads the skill, asks
      // budgetGap, and presents its first option (f003 + h005: 1 stop and the Airport Express Inn, relaxing "nonstop")
      // with the nonstop kept second.
      id: seedId(11),
      today: SEATTLE_DEC_TODAY,
      title: "Over budget: the over-budget-revision skill relaxes nonstop to 1 stop",
      message: "2 of us, Honolulu to Seattle Dec 11-15, $1,150 total. Nonstop flights.",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-12-11",
                returnDate: "2026-12-15",
                travelers: 2,
                budget: 1150,
                preferences: ["nonstop"],
              }),
            },
          ],
        },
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
                budget: 1150,
                travelers: 2,
                trips: [{ flightId: "f001", hotelId: "h002", reason: "Nonstop morning flight and a walkable inn by Pike Place." }],
              },
            },
          ],
        },
        { calls: [{ name: "loadSkill", args: { name: "over-budget-revision" } }] },
        { calls: [{ name: "budgetGap", args: {} }] },
        {
          calls: [
            {
              name: "presentTrips",
              args: {
                budget: 1150,
                travelers: 2,
                trips: [
                  {
                    flightId: "f003",
                    hotelId: "h005",
                    reason: "1 stop instead of nonstop, with an inn by the airport.",
                    relaxedPreference: { preference: "nonstop", how: "1 stop on Delta" },
                  },
                  { flightId: "f001", hotelId: "h002", reason: "The nonstop you asked for, over budget." },
                ],
                assumptions: ["Used SEA, Seattle's main airport."],
              },
            },
          ],
        },
        { text: "Nothing nonstop fits, so the best match has 1 stop and fits your budget; the nonstop is shown second, over budget." },
      ],
    },
    {
      // The revision limit (Issue 053): with $800 nothing fits. Round 1 keeps nonstop with the cheaper hostel (f001 +
      // h003, still over), round 2 takes budgetGap's only option, the cheapest package (f007 + h003: 2 stops, relaxing
      // "nonstop", still over), and a third budgetGap call is refused. Both rounds are recorded on the run.
      id: seedId(12),
      today: SEATTLE_DEC_TODAY,
      title: "Impossible budget: two revision rounds, then the server stops a third",
      message: "2 of us, Honolulu to Seattle Dec 11-15, $800 total. Nonstop flights.",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-12-11",
                returnDate: "2026-12-15",
                travelers: 2,
                budget: 800,
                preferences: ["nonstop"],
              }),
            },
          ],
        },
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
                budget: 800,
                travelers: 2,
                trips: [{ flightId: "f001", hotelId: "h002", reason: "Nonstop morning flight and a walkable inn by Pike Place." }],
              },
            },
          ],
        },
        { calls: [{ name: "loadSkill", args: { name: "over-budget-revision" } }] },
        { calls: [{ name: "budgetGap", args: {} }] },
        {
          calls: [
            {
              name: "presentTrips",
              args: {
                budget: 800,
                travelers: 2,
                trips: [
                  { flightId: "f001", hotelId: "h003", reason: "The same nonstop with a cheaper hostel in Capitol Hill." },
                  { flightId: "f001", hotelId: "h002", reason: "The nonstop and the inn by Pike Place you'd prefer." },
                ],
              },
            },
          ],
        },
        { calls: [{ name: "budgetGap", args: {} }] },
        {
          calls: [
            {
              name: "presentTrips",
              args: {
                budget: 800,
                travelers: 2,
                trips: [
                  {
                    flightId: "f007",
                    hotelId: "h003",
                    reason: "The cheapest package: 2 stops on Delta and the Capitol Hill hostel.",
                    relaxedPreference: { preference: "nonstop", how: "2 stops on Delta" },
                  },
                  { flightId: "f001", hotelId: "h002", reason: "The nonstop and the inn by Pike Place you'd prefer." },
                ],
                assumptions: ["Used SEA, Seattle's main airport."],
              },
            },
          ],
        },
        { calls: [{ name: "budgetGap", args: {} }] },
        {
          text:
            "Nothing fits your budget. The closest is shown first, 2 stops instead of nonstop with a hostel in Capitol Hill, and it is " +
            "still over budget; the nonstop you asked for is shown second.",
        },
      ],
    },
    {
      // The hotel-choice skill (Issue 056) on the saved Google Hotels search, which lists hotels cheapest first: the
      // first two are rated 2.7 and 2.6, so the agent skips them for 5 Green Tortoise Hostel (4.6 from 2,824 guests,
      // and the user allowed a hostel) and 3 Best Motel (3.9, the cheapest room rated 3.5 or more). Best Motel's total
      // still comes out higher: it is farther from the airport, and the server adds the longer ride.
      id: seedId(13),
      today: SEATTLE_DEC_TODAY,
      title: "Hotel choice: skips the cheapest low-rated hotels for well-reviewed ones",
      message: "2 of us, Honolulu to Seattle Dec 11-15, $1,500 total. Somewhere with good reviews; we don't mind a hostel.",
      flights: "fixture",
      hotels: "fixture",
      turns: [
        {
          calls: [
            {
              name: "recordRequest",
              args: request({
                origin: "Honolulu",
                destinations: ["Seattle"],
                departDate: "2026-12-11",
                returnDate: "2026-12-15",
                travelers: 2,
                budget: 1500,
                preferences: ["good reviews", "a hostel is fine"],
              }),
            },
          ],
        },
        {
          calls: [
            { name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2026-12-11", returnDate: "2026-12-15" } },
            { name: "searchHotels", args: { destination: "SEA", checkIn: "2026-12-11", checkOut: "2026-12-15", travelers: 2 } },
            { name: "loadSkill", args: { name: "hotel-choice" } },
          ],
        },
        {
          calls: [
            {
              name: "presentTrips",
              args: {
                budget: 1500,
                travelers: 2,
                trips: [
                  {
                    flightId: "f-1444-01",
                    hotelId: liveHotels[5],
                    reason: "Best rated: 4.6 from 2,824 guests; a hostel, as you allowed.",
                  },
                  {
                    flightId: "f-1444-01",
                    hotelId: liveHotels[3],
                    reason: "A private motel rated 3.9 by 255 guests, if you'd rather not share; farther from the airport.",
                  },
                ],
                assumptions: [
                  "Skipped the two cheapest hotels, rated 2.7 and 2.6.",
                  "The hotel search has no location data, so neither hotel was checked against downtown.",
                ],
              },
            },
          ],
        },
        {
          text:
            "Both trips fit your budget. The best match is Green Tortoise Hostel, rated 4.6 by 2,824 guests; Best Motel is a " +
            "private alternative rated 3.9. I skipped the two cheapest hotels for their low ratings. The search has no location " +
            "data, so I couldn't check how close either is to downtown.",
        },
      ],
    },
    {
      id: seedId(6),
      title: "Error: the LLM gateway is unreachable",
      message: "Honolulu to Los Angeles Dec 11-15, one traveler, $1,500.",
      turns: "unreachable",
    },
  ];
}

/** A stand-in LLM that fails the way an unreachable gateway does. */
const unreachableLlm = {
  chat: {
    completions: {
      create: async () => {
        throw new OpenAI.APIConnectionError({ message: "Connection error." });
      },
    },
  },
} as unknown as Pick<OpenAI, "chat">;

async function seed(s: Seed): Promise<string> {
  process.env.FLIGHT_PROVIDER = s.flights ?? "mock";
  process.env.HOTEL_PROVIDER = s.hotels ?? "mock";
  process.env.ACTIVITY_PROVIDER = s.activities ?? "mock";
  const llm = s.turns === "unreachable" ? unreachableLlm : fakeLlm(s.turns);
  const steps = process.env.AGENT_MAX_STEPS;
  if (s.maxSteps) process.env.AGENT_MAX_STEPS = String(s.maxSteps);
  let text: string;
  try {
    text = await new Response(runStream(await prepareRun({ message: s.message, parentRunId: s.parent ? seedId(s.parent) : undefined }), { llm, today: s.today })).text();
  } finally {
    if (steps === undefined) delete process.env.AGENT_MAX_STEPS;
    else process.env.AGENT_MAX_STEPS = steps;
  }
  const events = text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as RunEvent);
  const first = events[0];
  const last = events.at(-1);
  if (first?.type !== "run") throw new Error(`${s.title}: the stream did not start with a run id.`);

  // Save under the fixed id and drop the copy under the random one.
  const run = await getRun(first.runId);
  if (!run) throw new Error(`${s.title}: the run was not saved.`);
  const dir = process.env.SMARTTRIP_RUNS_DIR ?? path.join(projectRoot(), "data/runs");
  await saveRun({ ...run, runId: s.id });
  await unlink(path.join(dir, `${first.runId}.json`));
  return `${last?.type ?? "?"}${run.trips ? `, ${run.trips.length} trips` : ""}`;
}

async function main() {
  const original = process.env.FLIGHT_PROVIDER;
  for (const s of await seeds()) {
    const outcome = await seed(s);
    console.log(`${s.title} (${outcome})\n  http://localhost:3000/results/${s.id}`);
  }
  process.env.FLIGHT_PROVIDER = original;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
