import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { jsonResult, PRICE_IN_TEXT, ToolFailure, toolError } from "../lib/results";
import { closeRound, overBudgetNextStep } from "../lib/revisions";
import type { RunContext } from "../lib/runContext";
import { buildTrips, type Trip } from "../lib/trips";
import { tripWeather } from "../lib/weather";
import { todayIn } from "../lib/today";

const MAX_TRIPS = 5;
const MAX_ASSUMPTIONS = 4;

const noPrices = (text: string) => !PRICE_IN_TEXT.test(text);

/** Shared with the validateItinerary tool. */
export const relaxedPreferenceInput = z
  .object({
    preference: z
      .string()
      .trim()
      .min(1, "preference must not be empty.")
      .max(60)
      .describe('The recorded preference this trip gives up, exactly as recorded with recordRequest, e.g. "nonstop".'),
    how: z
      .string()
      .trim()
      .min(1, "how must not be empty.")
      .max(80, "how must be a few words (80 characters at most).")
      .refine(noPrices, "how must not contain prices; the cards show the server's totals.")
      .describe('What this trip does instead, in a few words from the tool results, e.g. "1 stop via SFO". No prices.'),
  })
  .describe(
    "Set only when this trip breaks one recorded preference because no option that meets it fits the budget. " +
      "Omit when the trip meets every preference.",
  );

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PLACES_PER_DAY = 3;

/** One day of a trip's plan; shared with the validateItinerary tool. */
export const dayPlanDayInput = z.object({
  date: z.string().regex(ISO_DATE, "date must be YYYY-MM-DD.").describe("A day of the hotel stay, YYYY-MM-DD (check-in to check-out)."),
  activityIds: z
    .array(z.string().trim().min(1))
    .min(1, "a day needs at least 1 place.")
    .max(MAX_PLACES_PER_DAY, `at most ${MAX_PLACES_PER_DAY} places a day.`)
    .describe(`1 to ${MAX_PLACES_PER_DAY} of the trip's activityIds for this day, in visiting order.`),
  rainyDayId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional: an indoor place from searchActivities (a museum, aquarium, library...) to swap in if it rains, not already on this day."),
});

export const presentTripsInput = z.object({
  budget: z
    .number()
    .positive("budget must be greater than 0 (USD).")
    .describe("Total trip budget in USD for all travelers, as recorded with recordRequest."),
  travelers: z
    .number()
    .int("travelers must be a whole number.")
    .min(1, "travelers must be at least 1.")
    .describe("Number of people traveling, as recorded with recordRequest."),
  trips: z
    .array(
      z.object({
        flightId: z.string().trim().min(1).describe("id of a flight from this conversation's searchFlights results, searched for the request's dates."),
        hotelId: z.string().trim().min(1).describe("id of a hotel from this conversation's searchHotels results for the request's dates, in the same destination."),
        activityIds: z
          .array(z.string().trim().min(1))
          .optional()
          .describe("ids from this conversation's searchActivities results for this trip's destination. The server adds a daily activity allowance per person to the trip's total. Omit if none."),
        reason: z
          .string()
          .trim()
          .min(1, "reason must not be empty.")
          .max(200, "reason must be one short sentence (200 characters at most).")
          // The cards show the server's totals next to the reason, so a price the model worked out would contradict them.
          .refine((r) => !PRICE_IN_TEXT.test(r), "reason must not contain prices; the cards show the server's totals.")
          .describe(
            'One short sentence on why this package, using facts from tool results, e.g. "Cheapest nonstop, hotel walkable to ' +
              'downtown". No dollar amounts or prices of any kind ("$120", "120 USD", "40 dollars"): the cards show the totals.',
          ),
        relaxedPreference: relaxedPreferenceInput.optional(),
        dayPlan: z
          .array(dayPlanDayInput)
          .max(14)
          .optional()
          .describe("Optional, with activityIds: which places on which day of the stay. Every activityId goes on exactly one day."),
      }),
    )
    .min(1, "Give at least 1 trip.")
    .max(MAX_TRIPS, `Give at most ${MAX_TRIPS} trips.`)
    .describe(`1 to ${MAX_TRIPS} packages, best match first. Make them different (e.g. lowest total, best location, best balance).`),
  assumptions: z
    .array(
      z
        .string()
        .trim()
        .min(1, "an assumption must not be empty.")
        .max(160, "each assumption must be one short sentence (160 characters at most).")
        .refine(noPrices, "assumptions must not contain prices; the cards show the server's totals."),
    )
    .max(MAX_ASSUMPTIONS, `Give at most ${MAX_ASSUMPTIONS} assumptions.`)
    .optional()
    .describe(
      `Up to ${MAX_ASSUMPTIONS} things you decided that the user didn't say, one short sentence each, e.g. "Picked Dec 11-15 ` +
        'for mid-December" or "Used SEA, Seattle\'s main airport". No prices. They are shown with the trips. Omit if none.',
    ),
});

export function registerPresentTrips(server: McpServer, ctx: RunContext) {
  server.registerTool(
    "presentTrips",
    {
      title: "Present trips",
      description:
        "Show the user 1 to 5 complete trip packages, chosen by id from this conversation's search results. The server looks up " +
        "each flight and hotel, computes every total (flights x travelers, hotel stay, airport transport), and ranks them: " +
        "your order is kept, except that over-budget trips move after those within budget. Never pass prices. " +
        "It also looks up each trip's weather (forecast, or last year's actuals beyond 16 days). It checks the plan against the " +
        "request first: a trip that breaks a recorded preference must name it in relaxedPreference. Returns { trips: [{ tripId, rank, flightId, hotelId, total, withinBudget, weather }] }, " +
        "plus revision: { round, changes } when it ends a budgetGap revision round, and nextStep when no trip is within budget (do it before answering); an unknown or mismatched id returns " +
        "an error naming it so you can fix the call. Call it once you have chosen; a later call replaces the trips shown.",
      inputSchema: presentTripsInput,
      annotations: { readOnlyHint: true },
    },
    async ({ budget, travelers, trips: choices, assumptions }) => {
      try {
        const built = buildTrips(choices, budget, travelers, ctx, assumptions ?? []);
        // One lookup per destination and dates, in parallel. A weather outage never fails the call.
        const deps = { today: ctx.today ?? todayIn() };
        const lookups = new Map<string, ReturnType<typeof tripWeather>>();
        const weatherFor = (t: Trip) => {
          const key = `${t.destination}|${t.flight.departDate}|${t.flight.returnDate}`;
          if (!lookups.has(key)) lookups.set(key, tripWeather(t.destination, t.flight.departDate, t.flight.returnDate, deps));
          return lookups.get(key)!;
        };
        const trips = await Promise.all(built.map(async (t) => ({ ...t, weather: await weatherFor(t) })));
        ctx.trips = trips;
        // Ends an over-budget revision round started by budgetGap, recording what the best match became.
        const revision = closeRound(ctx, trips);
        const nextStep = overBudgetNextStep(ctx, trips);
        return jsonResult({
          trips: trips.map((t) => ({
            tripId: t.tripId,
            rank: t.rank,
            flightId: t.flight.id,
            hotelId: t.hotel.id,
            total: t.totals.total,
            withinBudget: t.withinBudget,
            weather: t.weather && "summary" in t.weather ? t.weather.summary : "not found",
            ...(t.relaxedPreference ? { relaxedPreference: t.relaxedPreference.preference } : {}),
          })),
          ...(revision ? { revision: { round: revision.round, changes: revision.changes } } : {}),
          ...(nextStep ? { nextStep } : {}),
        });
      } catch (err) {
        if (err instanceof ToolFailure) return toolError(err.message);
        throw err;
      }
    },
  );
}
