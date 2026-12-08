import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { jsonResult, ToolFailure, toolError } from "../lib/results";
import type { RunContext } from "../lib/runContext";
import { lookUpChoices } from "../lib/trips";
import { validateItinerary } from "../lib/validateItinerary";
import { relaxedPreferenceInput } from "./presentTrips";

export const validateItineraryInput = z.object({
  budget: z.number().positive("budget must be greater than 0 (USD).").describe("Total trip budget in USD, as recorded."),
  travelers: z.number().int().min(1, "travelers must be at least 1.").describe("Number of people traveling, as recorded."),
  trips: z
    .array(
      z.object({
        flightId: z.string().trim().min(1).describe("id of a flight from this session's searchFlights results."),
        hotelId: z.string().trim().min(1).describe("id of a hotel from this session's searchHotels results."),
        relaxedPreference: relaxedPreferenceInput.optional(),
      }),
    )
    .min(1, "Give at least 1 trip.")
    .max(5, "Give at most 5 trips.")
    .describe("The packages to check, by id."),
});

/**
 * The plan checker on its own, for the MCP Inspector and other clients. The agent isn't offered it: presentTrips
 * already runs the same check on every call, and a separate step would cost tokens and steps.
 */
export function registerValidateItinerary(server: McpServer, ctx: RunContext) {
  server.registerTool(
    "validateItinerary",
    {
      title: "Validate itinerary",
      description:
        "Check trip packages (flight and hotel ids from this session's searches) against the recorded request: travelers, " +
        "budget, dates, origin, destinations, hotel guest count, flight and hotel in the same place, no duplicates, and " +
        "preferences (nonstop, downtown) met or named in relaxedPreference. Returns " +
        "{ ok, violations: [{ code, message, fixHint }] }, listing every problem at once. presentTrips runs the same check.",
      inputSchema: validateItineraryInput,
      annotations: { readOnlyHint: true },
    },
    async ({ budget, travelers, trips }) => {
      try {
        const records = lookUpChoices(trips.map((t) => ({ ...t, reason: "" })), ctx);
        const plan = records.map((r, i) => ({ ...r, relaxedPreference: trips[i].relaxedPreference ?? null }));
        return jsonResult(validateItinerary({ budget, travelers, trips: plan }, ctx.request));
      } catch (err) {
        if (err instanceof ToolFailure) return toolError(err.message);
        throw err;
      }
    },
  );
}
