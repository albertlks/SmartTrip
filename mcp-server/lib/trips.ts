import { checkBudget } from "../tools/checkBudget";
import { estimateTransport } from "../tools/estimateTransport";
import type { ActivityRecord } from "./activityProviders";
import type { HotelRecord } from "./data";
import type { FlightRecord } from "./flightProviders";
import type { Source } from "./providers";
import { roundMoney, ToolFailure } from "./results";
import type { RunContext } from "./runContext";
import { describeViolations, validateItinerary, type DayPlanChoice, type PlannedDay, type RelaxedPreference } from "./validateItinerary";
import type { WeatherResult, WeatherUnavailable } from "./weather";

/** One package the agent proposes: ids from this run's searches, and why it fits. */
export type TripChoice = {
  flightId: string;
  hotelId: string;
  activityIds?: string[];
  reason: string;
  relaxedPreference?: RelaxedPreference;
  dayPlan?: DayPlanChoice[];
};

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
  /** Places to visit the agent attached from searchActivities; empty when none (and in runs saved before Issue 045). */
  activities: ActivityRecord[];
  /** Weather for the stay, or why there is none; null in runs saved before weather existed. */
  weather: WeatherResult | WeatherUnavailable | null;
  totals: TripTotals;
  withinBudget: boolean;
  sources: { flight: Source; hotel: Source };
  /** The one preference this trip gives up, as the agent named it; null when it meets them all (absent in older runs). */
  relaxedPreference?: RelaxedPreference | null;
  /** The activities day by day, sorted by date (Issue 055); absent when the agent gave no day plan and in older runs. */
  dayPlan?: PlannedDay[];
  /** What the agent assumed that the user didn't say (dates picked, main airport...), the same for every trip of a call. */
  assumptions?: string[];
};

const fail = (message: string): never => {
  throw new ToolFailure(message);
};

const STALE_ID_HINT = "Use an id from a search in this conversation, or search again.";

type RecordOf = { flight: FlightRecord; hotel: HotelRecord; activity: ActivityRecord };

function lookup<K extends keyof RecordOf>(ctx: RunContext, kind: K, id: string, n: number): RecordOf[K] {
  const record = ctx.results.get(id);
  if (!record || record.kind !== kind) {
    fail(`Trip ${n}: unknown ${kind}Id "${id}". ${STALE_ID_HINT}`);
  }
  return record as RecordOf[K];
}

/** Each choice's flight, hotel, and activity records, looked up by id. Throws ToolFailure for an unknown id. */
export function lookUpChoices(
  choices: TripChoice[],
  ctx: RunContext,
): { flight: FlightRecord; hotel: HotelRecord; activities: ActivityRecord[]; dayPlan?: PlannedDay[] }[] {
  return choices.map((choice, i) => ({
    flight: lookup(ctx, "flight", choice.flightId, i + 1),
    hotel: lookup(ctx, "hotel", choice.hotelId, i + 1),
    activities: (choice.activityIds ?? []).map((id) => lookup(ctx, "activity", id, i + 1)),
    ...(choice.dayPlan?.length
      ? {
          dayPlan: choice.dayPlan.map(({ rainyDayId, ...day }) => ({
            ...day,
            ...(rainyDayId ? { rainyDay: lookup(ctx, "activity", rainyDayId, i + 1) } : {}),
          })),
        }
      : {}),
  }));
}

const DEFAULT_ACTIVITY_ALLOWANCE = 40;

/** USD per person per day set aside for activities on a trip that has some; ACTIVITY_ALLOWANCE overrides the $40. */
export function activityAllowancePerDay(): number {
  const n = Number(process.env.ACTIVITY_ALLOWANCE);
  return Number.isFinite(n) && n >= 0 && process.env.ACTIVITY_ALLOWANCE?.trim() ? n : DEFAULT_ACTIVITY_ALLOWANCE;
}

/**
 * Every number of one package: flights x travelers, the hotel stay, airport rides both ways, and the activity
 * allowance when the trip has activities. presentTrips and budgetGap both use it, so they can't disagree. Null when
 * the hotel has no location (airport rides can't be estimated).
 */
export function tripTotals(flight: FlightRecord, hotel: HotelRecord, withActivities: boolean, travelers: number, budget: number): TripTotals | null {
  if (hotel.milesToAirport === undefined) return null;
  const transport = estimateTransport({ milesToAirport: hotel.milesToAirport, travelers, roundTrip: true }).estimatedCost;
  const check = checkBudget({
    budget,
    flightCost: flight.price,
    travelers,
    hotelCostPerNight: hotel.pricePerNight,
    nights: hotel.nights,
    transportCost: transport,
  });
  // Google Maps gives no ticket prices, so a trip with activities sets aside a daily allowance per person (one day per
  // night of the stay). A trip without activities adds nothing.
  const activityAllowance = withActivities ? roundMoney(activityAllowancePerDay() * travelers * hotel.nights) : 0;
  const total = roundMoney(check.total + activityAllowance);
  return {
    flights: check.breakdown.flights,
    hotel: check.breakdown.hotel,
    transport: check.breakdown.transport,
    activityAllowance,
    total,
    budget,
    difference: roundMoney(budget - total),
  };
}

/**
 * Builds and ranks trips from the agent's choices. The agent's order is its judgment of best match; the only
 * change is that over-budget trips move after the ones within budget. Ids are looked up first, then the plan is
 * checked against the request (validateItinerary, every problem at once), then totals are computed. Throws
 * ToolFailure naming any problem.
 */
export function buildTrips(choices: TripChoice[], budget: number, travelers: number, ctx: RunContext, assumptions: string[] = []): Trip[] {
  const records = lookUpChoices(choices, ctx);
  const plan = records.map((r, i) => ({ ...r, relaxedPreference: choices[i].relaxedPreference ?? null }));
  const validation = validateItinerary({ budget, travelers, trips: plan }, ctx.request);
  if (!validation.ok) fail(describeViolations(validation.violations));

  const trips = choices.map((choice, i): Omit<Trip, "tripId" | "rank" | "bestMatch"> => {
    const n = i + 1;
    const { flight, hotel, activities, dayPlan } = records[i];

    // Live hotels without coordinates are dropped by the search, so this only guards against bad data.
    const totals = tripTotals(flight, hotel, activities.length > 0, travelers, budget);
    if (!totals) return fail(`Trip ${n}: hotel ${hotel.id} has no location, so airport rides can't be estimated. Pick another hotel.`);
    return {
      reason: choice.reason,
      destination: flight.destination,
      travelers,
      flight,
      hotel,
      activities,
      weather: null,
      totals,
      withinBudget: totals.total <= budget,
      sources: { flight: flight.source, hotel: hotel.source },
      relaxedPreference: choice.relaxedPreference ?? null,
      ...(dayPlan ? { dayPlan: [...dayPlan].sort((a, b) => a.date.localeCompare(b.date)) } : {}),
      assumptions,
    };
  });

  // Stable: keeps the agent's order inside each group.
  const ranked = [...trips.filter((t) => t.withinBudget), ...trips.filter((t) => !t.withinBudget)];
  return ranked.map((t, i) => ({ ...t, tripId: `t${i + 1}`, rank: i + 1, bestMatch: i === 0 }));
}
