import { ToolFailure } from "../mcp-server/lib/results";
import { findReturnFlights, type ReturnFlights } from "../mcp-server/lib/returnFlights";
import { newRunContext } from "../mcp-server/lib/runContext";
import { storageFor } from "../mcp-server/lib/storage";
import { updateRun, type SavedRun } from "./runStore";
import { isSnapshot, SNAPSHOT_RETURNS } from "./snapshotStore";
import { forVisitors, inProduction, looksInternal } from "../mcp-server/lib/publicText";

export type ReturnFlightsResponse = ReturnFlights | { error: string };

/**
 * A failed lookup is remembered for 10 minutes (Issue 061), so pressing "Show return flights" again, or a script
 * repeating the POST, gets the same answer instead of spending another search. Successes are saved on the run.
 */
export const FAILURE_TTL_SECONDS = 10 * 60;
const failureKey = (runId: string, tripId: string) => `return-failed-${runId}-${tripId}`;

async function rememberedFailure(runId: string, tripId: string): Promise<{ error: string } | null> {
  try {
    return await storageFor("cache").get<{ error: string }>(failureKey(runId, tripId));
  } catch {
    return null;
  }
}

async function rememberFailure(runId: string, tripId: string, failure: { error: string }): Promise<void> {
  try {
    await storageFor("cache").set(failureKey(runId, tripId), failure, FAILURE_TTL_SECONDS);
  } catch (err) {
    console.error(`[run ${runId}] could not remember the failed return lookup for ${tripId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Two clicks at once (or two tabs) share one fetch, so they can't spend two SerpApi searches.
const inFlight = new Map<string, Promise<ReturnFlightsResponse>>();

/**
 * The return options for one trip of a run: saved on the run after the first fetch, so opening the trip again costs
 * nothing. Returns null for an unknown trip; failures come back as { error } with a readable reason, and aren't saved.
 */
export async function getReturnFlights(run: SavedRun, tripId: string): Promise<ReturnFlightsResponse | null> {
  const trip = run.trips?.find((t) => t.tripId === tripId);
  if (!trip) return null;
  const saved = run.returns?.[tripId];
  if (saved) return saved;
  // A saved suggested trip is read-only: only its best match's returns were captured, and nothing is looked up.
  if (isSnapshot(run.runId)) return { error: SNAPSHOT_RETURNS };
  const failed = await rememberedFailure(run.runId, tripId);
  if (failed) return failed;

  const key = `${run.runId}/${tripId}`;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const work = (async (): Promise<ReturnFlightsResponse> => {
    const returnDate = trip.flight.returnDate ?? run.request?.returnDate ?? trip.hotel.checkOut;
    try {
      // One live search at most per request.
      const result = await findReturnFlights(trip.flight, returnDate, { ...newRunContext(run.runId), maxSerpapiCalls: 1 });
      // Applied to the latest copy inside the run's save queue, so another trip's returns saved meanwhile aren't lost.
      await updateRun(run.runId, (latest) => ({ ...latest, returns: { ...latest.returns, [tripId]: result } }));
      return result;
    } catch (err) {
      if (!(err instanceof ToolFailure)) console.error(`[run ${run.runId}] return flights for ${tripId}`, err);
      // A setup problem (a missing key, a bad provider name) is for the server log, not the visitor (Issue 062).
      if (err instanceof ToolFailure && inProduction() && looksInternal(err.message)) console.error(`[run ${run.runId}] return flights for ${tripId}: ${err.message}`);
      const reason = err instanceof ToolFailure ? forVisitors(err.message, "something went wrong.") : "something went wrong.";
      const failure = { error: `Return flight details unavailable: ${reason}` };
      await rememberFailure(run.runId, tripId, failure);
      return failure;
    }
  })();
  inFlight.set(key, work);
  try {
    return await work;
  } finally {
    inFlight.delete(key);
  }
}
