import { checkBudget } from "../tools/checkBudget";
import { estimateTransport } from "../tools/estimateTransport";
import type { HotelRecord } from "./data";
import type { FlightRecord } from "./flightProviders";
import type { Source } from "./providers";
import { ToolFailure } from "./results";
import type { RunContext } from "./runContext";
import { describeViolations, validateItinerary } from "./validateItinerary";
import type { WeatherResult, WeatherUnavailable } from "./weather";

/** One package the agent proposes: ids from this run's searches, and why it fits. */
export type TripChoice = { flightId: string; hotelId: string; activityIds?: string[]; reason: string };

export type TripTotals = {
  /** Round-trip fare per person x travelers. */
  flights: number;
  hotel: number;
  /** Rough rideshare estimate between the airport and the hotel, both ways. */
  transport: number;
  activityAllowance: number;
  total: number;
  budget: number;
  /** budget - total: positive is under budget, negative is over. */
  difference: number;
};

/** A complete trip as the results and detail pages show it. Every number is computed here, never by the model. */
export type Trip = {
  tripId: string;
  rank: number;
  bestMatch: boolean;
  reason: string;
  destination: string;
  travelers: number;
  flight: FlightRecord;
  hotel: HotelRecord;
  /** Filled in once searchActivities exists. */
  activities: [];
  /** Weather for the stay, or why there is none; null in runs saved before weather existed. */
  weather: WeatherResult | WeatherUnavailable | null;
  totals: TripTotals;
  withinBudget: boolean;
  sources: { flight: Source; hotel: Source };
};

const fail = (message: string): never => {
  throw new ToolFailure(message);
};

const STALE_ID_HINT = "Use an id from a search in this conversation, or search again.";

function lookup<K extends "flight" | "hotel">(ctx: RunContext, kind: K, id: string, n: number) {
  const record = ctx.results.get(id);
  if (!record || record.kind !== kind) {
    fail(`Trip ${n}: unknown ${kind}Id "${id}". ${STALE_ID_HINT}`);
  }
  return record as K extends "flight" ? FlightRecord : HotelRecord;
}

/** Each choice's flight and hotel records, looked up by id. Throws ToolFailure for an unknown id. */
export function lookUpChoices(choices: TripChoice[], ctx: RunContext): { flight: FlightRecord; hotel: HotelRecord }[] {
  return choices.map((choice, i) => ({ flight: lookup(ctx, "flight", choice.flightId, i + 1), hotel: lookup(ctx, "hotel", choice.hotelId, i + 1) }));
}

/**
 * Builds and ranks trips from the agent's choices. The agent's order is its judgment of best match; the only
 * change is that over-budget trips move after the ones within budget. Ids are looked up first, then the plan is
 * checked against the request (validateItinerary, every problem at once), then totals are computed. Throws
 * ToolFailure naming any problem.
 */
export function buildTrips(choices: TripChoice[], budget: number, travelers: number, ctx: RunContext): Trip[] {
  const records = lookUpChoices(choices, ctx);
  const validation = validateItinerary({ budget, travelers, trips: records }, ctx.request);
  if (!validation.ok) fail(describeViolations(validation.violations));

  const trips = choices.map((choice, i): Omit<Trip, "tripId" | "rank" | "bestMatch"> => {
    const n = i + 1;
    const { flight, hotel } = records[i];
    const unknownActivity = choice.activityIds?.find((id) => !ctx.results.has(id));
    if (unknownActivity) fail(`Trip ${n}: unknown activityId "${unknownActivity}". ${STALE_ID_HINT}`);

    // Live hotels without coordinates are dropped by the search, so this only guards against bad data.
    if (hotel.milesToAirport === undefined) fail(`Trip ${n}: hotel ${hotel.id} has no location, so airport rides can't be estimated. Pick another hotel.`);
    const transport = estimateTransport({ milesToAirport: hotel.milesToAirport!, travelers, roundTrip: true }).estimatedCost;
    const check = checkBudget({
      budget,
      flightCost: flight.price,
      travelers,
      hotelCostPerNight: hotel.pricePerNight,
      nights: hotel.nights,
      transportCost: transport,
    });
    // No activity costs yet: the allowance arrives with searchActivities.
    const activityAllowance = 0;
    return {
      reason: choice.reason,
      destination: flight.destination,
      travelers,
      flight,
      hotel,
      activities: [],
      weather: null,
      totals: {
        flights: check.breakdown.flights,
        hotel: check.breakdown.hotel,
        transport: check.breakdown.transport,
        activityAllowance,
        total: check.total,
        budget,
        difference: Math.round((budget - check.total) * 100) / 100,
      },
      withinBudget: check.withinBudget,
      sources: { flight: flight.source, hotel: hotel.source },
    };
  });

  // Stable: keeps the agent's order inside each group.
  const ranked = [...trips.filter((t) => t.withinBudget), ...trips.filter((t) => !t.withinBudget)];
  return ranked.map((t, i) => ({ ...t, tripId: `t${i + 1}`, rank: i + 1, bestMatch: i === 0 }));
}
