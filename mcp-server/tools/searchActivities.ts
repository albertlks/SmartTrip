import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { AREA_MILES, assignAreas } from "../lib/activityAreas";
import { findActivities, type ActivityRecord } from "../lib/activityProviders";
import { jsonResult, ToolFailure, toolError } from "../lib/results";
import type { RunContext } from "../lib/runContext";
import { airportCode } from "../lib/schemas";

export const searchActivitiesInput = z.object({
  destination: airportCode("destination").describe('The trip\'s destination, as its 3-letter airport code (e.g. "SEA").'),
  query: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .optional()
    .describe('What to look for, e.g. "things to do", "museums", "parks". Default "things to do".'),
});

/** Fields of a searchActivities result the model sees, so skills that name one in backticks are checked against them. */
export const ACTIVITY_FIELDS = [
  "source", "savedQuery", "count", "results",
  "id", "name", "type", "categories", "area", "rating", "reviews", "priceLevel", "address", "description", "milesFromCenter",
] as const satisfies readonly (keyof ActivityRecord | "source" | "savedQuery" | "count" | "results")[];

/** What the model sees: no coordinates or bookkeeping. */
function forModel(r: ActivityRecord) {
  const { kind: _k, source: _s, destination: _d, latitude: _lat, longitude: _lon, cache: _c, fetchedAt: _f, ...rest } = r;
  return rest;
}

export function registerSearchActivities(server: McpServer, ctx: RunContext) {
  server.registerTool(
    "searchActivities",
    {
      title: "Search activities",
      description:
        "Find well-reviewed places to visit at a destination (Google Maps), best first: places with fewer than 20 reviews are " +
        "left out, and ratings are weighted by review count. Returns { source, savedQuery?, count, results: [{ id, name, type?, " +
        "categories?, area, rating, reviews, priceLevel?, address?, description?, milesFromCenter? }] }, at most 8. categories " +
        `are Google's (e.g. "Art museum", "Park"). Places with the same area letter are within about ${AREA_MILES} mile of ` +
        "each other, also across searches for the same destination in this conversation. There are no ticket prices: " +
        "pass chosen ids as presentTrips activityIds and the server adds a daily activity allowance to that trip's total. " +
        "Never state or estimate what an activity costs.",
      inputSchema: searchActivitiesInput,
      annotations: { readOnlyHint: true },
    },
    async ({ destination, query }) => {
      try {
        const { source, results, savedQuery } = await findActivities({ destination, query: query ?? "things to do" }, ctx);
        if (results.length === 0) return toolError(`No well-reviewed places found for ${destination}. Present the trip without activities.`);
        const known = [...ctx.results.values()].filter((r): r is ActivityRecord => r.kind === "activity");
        const placed = assignAreas(results, known);
        // Saved for presentTrips, which looks activities up by id.
        for (const r of placed) ctx.results.set(r.id, r);
        return jsonResult({ source, ...(savedQuery ? { savedQuery } : {}), count: placed.length, results: placed.map(forModel) });
      } catch (err) {
        if (err instanceof ToolFailure) return toolError(err.message);
        throw err;
      }
    },
  );
}
