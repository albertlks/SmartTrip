import type { HotelRecord } from "./data";
import type { FlightRecord } from "./flightProviders";
import { roundMoney } from "./results";
import type { RoundInfo } from "./revisions";
import type { RunContext } from "./runContext";
import { tripTotals, type Trip } from "./trips";
import { brokenPreferences, validateItinerary } from "./validateItinerary";

// For a trip presentTrips showed, how far it is over budget and which packages from this run's own search results
// would close the gap. Every number comes from tripTotals, the same function presentTrips uses; nothing is searched.
// Changes that need a new search (other dates, a nearby airport) are out of reach here.

const MAX_OPTIONS = 5;
/** Fitting options listed before the single-change ones are added. */
const TOP_FITTING = 3;

export type GapOption = {
  flightId: string;
  hotelId: string;
  /** Whether the option keeps the trip's activities (and their allowance). */
  keepsActivities: boolean;
  total: number;
  saves: number;
  fits: boolean;
  /** Recorded preferences this option breaks (only those the server can check). */
  relaxes: string[];
  /** What differs from the trip, in words, without prices: "flight: nonstop → 1 stop (Delta); same hotel". */
  changes: string;
};

export type BudgetGap = {
  tripId: string;
  total: number;
  budget: number;
  /** How far over budget the trip is; 0 when it fits. */
  gap: number;
  /** Cheaper packages from this run's results, best first: fitting without relaxing anything, then the smallest step. */
  options: GapOption[];
  /** The lowest total this run's results allow for the trip's destination and dates, and what it relaxes. */
  cheapestPossible: { flightId: string; hotelId: string; total: number; gap: number; relaxes: string[] } | null;
};

/** Every field of a budgetGap tool result, so skills that name one in backticks are checked against the real names. */
export const GAP_FIELDS = [
  "tripId", "total", "budget", "gap", "options", "cheapestPossible", "round", "roundsLeft",
  "flightId", "hotelId", "keepsActivities", "saves", "fits", "relaxes", "changes",
] as const satisfies readonly (keyof BudgetGap | keyof GapOption | keyof RoundInfo)[];

type Candidate = GapOption & { flight: FlightRecord; hotel: HotelRecord; addedStops: number };

const stopsLabel = (stops: number) => (stops === 0 ? "nonstop" : `${stops} stop${stops === 1 ? "" : "s"}`);

/** What differs between a trip and another package, in words, without prices. Also used for recorded revisions. */
export function describeChange(trip: Trip, flight: FlightRecord, hotel: HotelRecord, keepsActivities: boolean): string {
  const parts: string[] = [];
  if (flight.id !== trip.flight.id) {
    parts.push(`flight: ${stopsLabel(trip.flight.stops)} → ${stopsLabel(flight.stops)}${flight.airline ? ` (${flight.airline})` : ""}`);
  } else {
    parts.push("same flight");
  }
  parts.push(hotel.id !== trip.hotel.id ? `hotel: ${trip.hotel.name} → ${hotel.name}` : "same hotel");
  if (trip.activities.length > 0 && !keepsActivities) parts.push("no activities (no allowance)");
  return parts.join("; ");
}

/**
 * Best first: options that fit, relaxing the fewest preferences, adding the fewest stops, and keeping the most of
 * the trip (the highest total under budget); then the ones that don't fit, biggest saving first.
 */
function compare(a: Candidate, b: Candidate): number {
  if (a.fits !== b.fits) return a.fits ? -1 : 1;
  if (!a.fits) return a.total - b.total;
  return a.relaxes.length - b.relaxes.length || a.addedStops - b.addedStops || b.total - a.total;
}

export function budgetGap(trip: Trip, ctx: RunContext): BudgetGap {
  const { travelers } = trip;
  const budget = trip.totals.budget;
  const gap = roundMoney(Math.max(0, trip.totals.total - budget));
  const preferences = ctx.request?.preferences ?? [];
  const records = [...ctx.results.values()];
  const flights = records.filter(
    (r): r is FlightRecord =>
      r.kind === "flight" &&
      r.destination === trip.flight.destination &&
      r.departDate === trip.flight.departDate &&
      r.returnDate === trip.flight.returnDate,
  );
  const hotels = records.filter(
    (r): r is HotelRecord =>
      r.kind === "hotel" && r.destination === trip.hotel.destination && r.checkIn === trip.hotel.checkIn && r.checkOut === trip.hotel.checkOut,
  );
  const activityChoices = trip.activities.length > 0 ? [true, false] : [false];

  // Every package presentTrips would accept (any problem but a broken preference rules it out), with its total.
  const all: Candidate[] = [];
  for (const flight of flights) {
    for (const hotel of hotels) {
      for (const keepsActivities of activityChoices) {
        const activities = keepsActivities ? trip.activities : [];
        const check = validateItinerary({ budget, travelers, trips: [{ flight, hotel, activities }] }, ctx.request);
        if (check.violations.some((v) => v.code !== "PREFERENCE_NOT_MET")) continue;
        const totals = tripTotals(flight, hotel, keepsActivities, travelers, budget);
        if (!totals) continue;
        all.push({
          flightId: flight.id,
          hotelId: hotel.id,
          keepsActivities,
          total: totals.total,
          saves: roundMoney(trip.totals.total - totals.total),
          fits: totals.total <= budget,
          relaxes: brokenPreferences({ flight, hotel }, preferences),
          changes: describeChange(trip, flight, hotel, keepsActivities),
          flight,
          hotel,
          addedStops: Math.max(0, flight.stops - trip.flight.stops),
        });
      }
    }
  }

  const cheapest = all.reduce<Candidate | null>((best, c) => (!best || c.total < best.total ? c : best), null);
  const cheapestPossible = cheapest && {
    flightId: cheapest.flightId,
    hotelId: cheapest.hotelId,
    total: cheapest.total,
    gap: roundMoney(Math.max(0, cheapest.total - budget)),
    relaxes: cheapest.relaxes,
  };
  if (gap === 0) return { tripId: trip.tripId, total: trip.totals.total, budget, gap, options: [], cheapestPossible };

  const keepsAll = trip.activities.length > 0;
  const cheaper = all.filter((c) => c.saves > 0).sort(compare);
  // The cheapest single changes, so the agent sees each lever on its own as well as the best overall packages.
  const cheapestWhere = (keep: (c: Candidate) => boolean) => cheaper.filter(keep).sort((a, b) => a.total - b.total)[0];
  const singles = [
    cheapestWhere((c) => c.flightId === trip.flight.id && c.keepsActivities === keepsAll), // hotel only
    cheapestWhere((c) => c.hotelId === trip.hotel.id && c.keepsActivities === keepsAll), // flight only
    cheapestWhere((c) => c.flightId === trip.flight.id && c.hotelId === trip.hotel.id), // activities only
  ];
  // When nothing fits, the cheapest package (the first not-fitting one) is listed too, so the agent can show it.
  const top = cheaper.some((c) => c.fits) ? cheaper.filter((c) => c.fits).slice(0, TOP_FITTING) : cheaper.slice(0, 1);
  const picked = new Set([...top, ...singles.filter((c) => c !== undefined)]);
  const options = [...picked]
    .sort(compare)
    .slice(0, MAX_OPTIONS)
    .map(({ flight: _f, hotel: _h, addedStops: _s, ...option }) => option);

  return { tripId: trip.tripId, total: trip.totals.total, budget, gap, options, cheapestPossible };
}
