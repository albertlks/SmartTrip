import type { ActivityRecord } from "./activityProviders";
import type { HotelRecord } from "./data";
import type { FlightRecord } from "./flightProviders";
import type { RunContext } from "./runContext";

// A deterministic check of a plan (the packages the agent wants to present) against what the user asked for. It runs
// inside presentTrips before any total is computed, and lists every problem at once with a hint for fixing it, so the
// agent can correct them all in one retry. A check whose data is missing (an older record, a place the airport lookup
// can't resolve) is skipped rather than failed: it can't be verified either way.

export type ViolationCode =
  | "TRAVELERS_MISMATCH"
  | "BUDGET_MISMATCH"
  | "FLIGHT_DATES"
  | "HOTEL_DATES"
  | "DESTINATION_PAIRING"
  | "DUPLICATE_PACKAGE"
  | "HOTEL_GUESTS"
  | "ORIGIN_MISMATCH"
  | "DESTINATION_NOT_REQUESTED"
  | "ACTIVITY_DESTINATION"
  | "PREFERENCE_NOT_MET"
  | "RELAXED_UNKNOWN_PREFERENCE"
  | "DAY_PLAN";

export type Violation = { code: ViolationCode; message: string; fixHint: string };
export type Validation = { ok: boolean; violations: Violation[] };

/** A preference a trip gives up, named as recorded, and how (e.g. { preference: "nonstop", how: "1 stop via SFO" }). */
export type RelaxedPreference = { preference: string; how: string };

/** One day of a trip's plan as the agent chose it: up to 3 of the trip's activities in visiting order, and an indoor place for rain. */
export type DayPlanChoice = { date: string; activityIds: string[]; rainyDayId?: string };
/** The same day with the rainy-day place looked up, as presentTrips saves it. */
export type PlannedDay = { date: string; activityIds: string[]; rainyDay?: ActivityRecord };

export type ItineraryPlan = {
  budget: number;
  travelers: number;
  /** The packages in the agent's order, with their full records already looked up by id. */
  trips: {
    flight: FlightRecord;
    hotel: HotelRecord;
    activities?: ActivityRecord[];
    relaxedPreference?: RelaxedPreference | null;
    dayPlan?: PlannedDay[];
  }[];
};
export type ItineraryRequest = NonNullable<RunContext["request"]>;

/** "JFK, LGA or EWR" */
const either = (codes: string[]) => {
  const list = codes.slice(0, 3);
  return list.length > 1 ? `${list.slice(0, -1).join(", ")} or ${list.at(-1)}` : (list[0] ?? "");
};

/** Hotels farther than this from downtown don't meet a "downtown" preference (the evaluation's threshold too). */
export const DOWNTOWN_MAX_MILES = 1;

const normalize = (text: string) => text.trim().toLowerCase();

/**
 * The preferences the server can check from the records. Anything else ("nice hotel", "no red-eyes") is not checked,
 * but a trip may still name it as relaxed. A check whose data is missing (live hotels have no downtown distance) is
 * skipped.
 */
const PREFERENCE_CHECKS: {
  matches: RegExp;
  broken: (t: { flight: FlightRecord; hotel: HotelRecord }) => { message: string; fix: string } | null;
}[] = [
  {
    matches: /\b(non-?stop|direct)\b/i,
    broken: ({ flight }) =>
      flight.stops === 0
        ? null
        : { message: `flight ${flight.id} has ${flight.stops} stop${flight.stops === 1 ? "" : "s"}`, fix: "Choose a nonstop flight" },
  },
  {
    matches: /\bdowntown\b/i,
    broken: ({ hotel }) =>
      hotel.milesToDowntown === undefined || hotel.milesToDowntown <= DOWNTOWN_MAX_MILES
        ? null
        : { message: `hotel ${hotel.id} is ${hotel.milesToDowntown} mi from downtown`, fix: `Choose a hotel within ${DOWNTOWN_MAX_MILES} mi of downtown` },
  },
];

type PlanTrip = ItineraryPlan["trips"][number];

/** Each recorded preference this package breaks, among those the server can check, with what to say about it. */
export function preferenceProblems(trip: PlanTrip, preferences: string[]): { preference: string; message: string; fix: string }[] {
  return preferences.flatMap((preference) =>
    PREFERENCE_CHECKS.flatMap((rule) => {
      const broken = rule.matches.test(preference) ? rule.broken(trip) : null;
      return broken ? [{ preference, ...broken }] : [];
    }),
  );
}

/** The recorded preferences this package breaks (only those the server can check), as recorded. */
export const brokenPreferences = (trip: PlanTrip, preferences: string[]) => [...new Set(preferenceProblems(trip, preferences).map((p) => p.preference))];

export function validateItinerary(plan: ItineraryPlan, request?: ItineraryRequest): Validation {
  const violations: Violation[] = [];
  const add = (code: ViolationCode, message: string, fixHint: string) => violations.push({ code, message, fixHint });

  if (request) {
    if (request.travelers !== plan.travelers) {
      add("TRAVELERS_MISMATCH", `travelers is ${plan.travelers}, but the recorded request says ${request.travelers}.`, "Use the recorded value.");
    }
    if (request.budget !== null && request.budget !== plan.budget) {
      add("BUDGET_MISMATCH", `budget is ${plan.budget}, but the recorded request says ${request.budget}.`, "Use the recorded value.");
    }
  }

  // Hotels must hold the recorded travelers (the plan's own count when there's no request). Comparing with a wrong
  // plan.travelers would send the agent to re-search hotels for the wrong group size.
  const party = request?.travelers ?? plan.travelers;
  const origins = request?.originCodes ?? [];
  const destinationLists = request?.destinationCodes ?? [];
  // Every destination must resolve; otherwise a flight to an unresolved one can't be told apart from a wrong one.
  const destinations = destinationLists.length > 0 && destinationLists.every((l) => l.length > 0) ? destinationLists.flat() : [];

  const seen = new Set<string>();
  plan.trips.forEach((trip, i) => {
    const { flight, hotel, activities = [] } = trip;
    const n = i + 1;
    if (request?.departDate && request.returnDate) {
      if (flight.departDate !== request.departDate || (flight.returnDate && flight.returnDate !== request.returnDate)) {
        add(
          "FLIGHT_DATES",
          `Trip ${n}: flight ${flight.id} was searched for ${flight.departDate} to ${flight.returnDate ?? "?"}, but the request is ` +
            `${request.departDate} to ${request.returnDate}.`,
          "Search flights again with the request's dates.",
        );
      }
      if (hotel.checkIn !== request.departDate || hotel.checkOut !== request.returnDate) {
        add(
          "HOTEL_DATES",
          `Trip ${n}: hotel ${hotel.id} was searched for ${hotel.checkIn} to ${hotel.checkOut}, but the request is ` +
            `${request.departDate} to ${request.returnDate}.`,
          "Search hotels again with the request's dates.",
        );
      }
    }
    if (flight.destination !== hotel.destination) {
      add(
        "DESTINATION_PAIRING",
        `Trip ${n}: flight ${flight.id} goes to ${flight.destination} but hotel ${hotel.id} is in ${hotel.destination}.`,
        "Pair them by destination.",
      );
    }
    if (hotel.guests !== undefined && hotel.guests !== party) {
      add(
        "HOTEL_GUESTS",
        `Trip ${n}: hotel ${hotel.id} was searched for ${hotel.guests} guest${hotel.guests === 1 ? "" : "s"}, but the trip is for ` +
          `${party} travelers, so its price may not hold.`,
        `Search hotels again with travelers: ${party}.`,
      );
    }
    if (origins.length > 0 && !origins.includes(flight.origin)) {
      add(
        "ORIGIN_MISMATCH",
        `Trip ${n}: flight ${flight.id} leaves from ${flight.origin}, but the recorded origin is ${either(origins)}.`,
        `Search flights again from ${origins[0]}.`,
      );
    }
    if (destinations.length > 0 && !destinations.includes(flight.destination)) {
      add(
        "DESTINATION_NOT_REQUESTED",
        `Trip ${n}: flight ${flight.id} goes to ${flight.destination}, which isn't a recorded destination (${either(destinations)}).`,
        "Use a flight to a recorded destination, or record the new destination with recordRequest first.",
      );
    }
    for (const activity of activities) {
      if (activity.destination !== flight.destination) {
        add(
          "ACTIVITY_DESTINATION",
          `Trip ${n}: activity ${activity.id} (${activity.name}) is in ${activity.destination}, but the trip goes to ${flight.destination}.`,
          `Use activities from a searchActivities call for ${flight.destination}.`,
        );
      }
    }
    dayPlanProblems(trip, n).forEach((p) => add("DAY_PLAN", p.message, p.fix));
    // Preferences are requirements: a trip that breaks one must say so in relaxedPreference, naming it as recorded.
    if (request?.preferences) {
      const recorded = request.preferences;
      const relaxed = trip.relaxedPreference ? normalize(trip.relaxedPreference.preference) : null;
      if (relaxed !== null && !recorded.some((p) => normalize(p) === relaxed)) {
        add(
          "RELAXED_UNKNOWN_PREFERENCE",
          `Trip ${n}: relaxedPreference names "${trip.relaxedPreference!.preference}", which isn't a recorded preference ` +
            `(${recorded.length > 0 ? recorded.map((p) => `"${p}"`).join(", ") : "none recorded"}).`,
          "Name a recorded preference exactly as recorded, or leave relaxedPreference out.",
        );
      }
      for (const broken of preferenceProblems(trip, recorded.filter((p) => normalize(p) !== relaxed))) {
        add(
          "PREFERENCE_NOT_MET",
          `Trip ${n}: ${broken.message}, but the user asked for "${broken.preference}".`,
          `${broken.fix}. If none fits the budget, keep this trip and set relaxedPreference: { preference: "${broken.preference}", how: <what changed> }.`,
        );
      }
    }
    const pair = `${flight.id}+${hotel.id}`;
    if (seen.has(pair)) add("DUPLICATE_PACKAGE", `Trip ${n} repeats flight ${flight.id} with hotel ${hotel.id}.`, "Offer different packages.");
    seen.add(pair);
  });

  return { ok: violations.length === 0, violations };
}

/**
 * A day plan must stay inside the hotel stay, give each date once, use each of the trip's activities on exactly one
 * day (only those), and offer a rainy-day place from the same destination that isn't already on that day.
 */
function dayPlanProblems(trip: PlanTrip, n: number): { message: string; fix: string }[] {
  const days = trip.dayPlan ?? [];
  if (days.length === 0) return [];
  const activities = trip.activities ?? [];
  if (activities.length === 0) {
    return [{ message: `Trip ${n}: dayPlan lists days, but the trip has no activityIds.`, fix: "Put the day plan's places in activityIds too, or leave dayPlan out." }];
  }
  const problems: { message: string; fix: string }[] = [];
  const ids = activities.map((a) => a.id);
  const { checkIn, checkOut } = trip.hotel;
  const dates = new Set<string>();
  const placed = new Map<string, string>();
  for (const day of days) {
    if (day.date < checkIn || day.date > checkOut) {
      problems.push({ message: `Trip ${n}: dayPlan date ${day.date} is outside the stay (${checkIn} to ${checkOut}).`, fix: `Use dates from ${checkIn} to ${checkOut}.` });
    }
    if (dates.has(day.date)) problems.push({ message: `Trip ${n}: dayPlan lists ${day.date} twice.`, fix: "Give each date once, with all of that day's places." });
    dates.add(day.date);
    for (const id of day.activityIds) {
      if (!ids.includes(id)) {
        problems.push({ message: `Trip ${n}: dayPlan ${day.date} has ${id}, which isn't in the trip's activityIds.`, fix: `Use the trip's activityIds (${ids.join(", ")}), or add it there.` });
      } else if (placed.has(id)) {
        problems.push({ message: `Trip ${n}: ${id} is planned on ${placed.get(id)} and again on ${day.date}.`, fix: "Put each place on one day." });
      } else {
        placed.set(id, day.date);
      }
    }
    const rainy = day.rainyDay;
    if (rainy && rainy.destination !== trip.flight.destination) {
      problems.push({
        message: `Trip ${n}: the rainy-day place for ${day.date}, ${rainy.id} (${rainy.name}), is in ${rainy.destination}, but the trip goes to ${trip.flight.destination}.`,
        fix: `Use a place from a searchActivities call for ${trip.flight.destination}.`,
      });
    }
    if (rainy && day.activityIds.includes(rainy.id)) {
      problems.push({ message: `Trip ${n}: the rainy-day place for ${day.date}, ${rainy.id}, is already planned that day.`, fix: "Pick a different indoor place for rain, or leave rainyDayId out." });
    }
  }
  const unplanned = ids.filter((id) => !placed.has(id));
  if (unplanned.length > 0) {
    problems.push({ message: `Trip ${n}: ${unplanned.join(", ")} ${unplanned.length === 1 ? "is" : "are"} in activityIds but on no day of the dayPlan.`, fix: "Put each place on a day, or remove it from activityIds." });
  }
  return problems;
}

/** The error presentTrips returns: every problem on its own line, with its fix. */
export function describeViolations(violations: Violation[]): string {
  const lines = violations.map((v) => `- ${v.code}: ${v.message} Fix: ${v.fixHint}`);
  return `validateItinerary found ${violations.length} problem${violations.length === 1 ? "" : "s"} with these trips. Fix all of them and call presentTrips again.\n${lines.join("\n")}`;
}
