import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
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
        "rating, reviews, priceLevel?, address?, description?, milesFromCenter? }] }, at most 8. There are no ticket prices: " +
        "pass chosen ids as presentTrips activityIds and the server adds a daily activity allowance to that trip's total. " +
        "Never state or estimate what an activity costs.",
      inputSchema: searchActivitiesInput,
      annotations: { readOnlyHint: true },
    },
    async ({ destination, query }) => {
      try {
        const { source, results, savedQuery } = await findActivities({ destination, query: query ?? "things to do" }, ctx);
        if (results.length === 0) return toolError(`No well-reviewed places found for ${destination}. Present the trip without activities.`);
        // Saved for presentTrips, which looks activities up by id.
        for (const r of results) ctx.results.set(r.id, r);
        return jsonResult({ source, ...(savedQuery ? { savedQuery } : {}), count: results.length, results: results.map(forModel) });
      } catch (err) {
        if (err instanceof ToolFailure) return toolError(err.message);
        throw err;
      }
    },
  );
}
