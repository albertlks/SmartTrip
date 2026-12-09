import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { budgetGap } from "../lib/budgetGap";
import { jsonResult, toolError } from "../lib/results";
import { MAX_REVISION_ROUNDS, openRound } from "../lib/revisions";
import type { RunContext } from "../lib/runContext";

export const budgetGapInput = z.object({
  tripId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('A tripId from the last presentTrips result, e.g. "t1". Omit for the best match.'),
});

export function registerBudgetGap(server: McpServer, ctx: RunContext) {
  server.registerTool(
    "budgetGap",
    {
      title: "Budget gap",
      description:
        "For a trip the last presentTrips call showed (the best match by default): how far it is over budget, and which " +
        "flight and hotel packages from this conversation's search results would close the gap. The server computes every " +
        "total the same way presentTrips does and lists the recorded preferences each option would relax. Makes no searches, " +
        "so it can't suggest other dates or a nearby airport. Returns { tripId, total, budget, gap, options: [{ flightId, " +
        "hotelId, keepsActivities, total, saves, fits, relaxes, changes }], cheapestPossible, round, roundsLeft }, best option " +
        "first: fitting without relaxing anything, then the smallest step. A revision round is a budgetGap call on an " +
        `over-budget trip and the presentTrips call after it; a run gets at most ${MAX_REVISION_ROUNDS}, and a third is refused.`,
      inputSchema: budgetGapInput,
      annotations: { readOnlyHint: true },
    },
    async ({ tripId }) => {
      const trips = ctx.trips ?? [];
      if (trips.length === 0) return toolError("No trips yet: call presentTrips first; budgetGap works on the trips it showed.");
      const trip = tripId ? trips.find((t) => t.tripId === tripId) : trips[0];
      if (!trip) return toolError(`Unknown tripId "${tripId}". The trips shown are ${trips.map((t) => t.tripId).join(", ")}.`);
      const gap = budgetGap(trip, ctx);
      const round = openRound(ctx, trip, gap);
      if (!round.ok) return toolError(round.message);
      return jsonResult({ ...gap, ...round.info });
    },
  );
}
