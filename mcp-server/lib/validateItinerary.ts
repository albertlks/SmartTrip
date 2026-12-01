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
  | "ACTIVITY_DESTINATION";

export type Violation = { code: ViolationCode; message: string; fixHint: string };
export type Validation = { ok: boolean; violations: Violation[] };

export type ItineraryPlan = {
  budget: number;
  travelers: number;
  /** The packages in the agent's order, with their full records already looked up by id. */
  trips: { flight: FlightRecord; hotel: HotelRecord; activities?: ActivityRecord[] }[];
};
export type ItineraryRequest = NonNullable<RunContext["request"]>;

/** "JFK, LGA or EWR" */
const either = (codes: string[]) => {
  const list = codes.slice(0, 3);
  return list.length > 1 ? `${list.slice(0, -1).join(", ")} or ${list.at(-1)}` : (list[0] ?? "");
};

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
  plan.trips.forEach(({ flight, hotel, activities = [] }, i) => {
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
    const pair = `${flight.id}+${hotel.id}`;
    if (seen.has(pair)) add("DUPLICATE_PACKAGE", `Trip ${n} repeats flight ${flight.id} with hotel ${hotel.id}.`, "Offer different packages.");
    seen.add(pair);
  });

  return { ok: violations.length === 0, violations };
}

/** The error presentTrips returns: every problem on its own line, with its fix. */
export function describeViolations(violations: Violation[]): string {
  const lines = violations.map((v) => `- ${v.code}: ${v.message} Fix: ${v.fixHint}`);
  return `validateItinerary found ${violations.length} problem${violations.length === 1 ? "" : "s"} with these trips. Fix all of them and call presentTrips again.\n${lines.join("\n")}`;
}
