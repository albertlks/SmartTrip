import { getReturnFlights } from "@/agent/runReturns";
import { getRun } from "@/agent/runStore";
import { isSnapshot } from "@/agent/snapshotStore";
import { requireAccess } from "@/lib/access";

/**
 * The return-flight options for one trip. A POST, so link prefetching or crawlers can never spend a SerpApi search.
 * Failures answer 200 with { error } so the detail page can show the reason; unknown runs and trips are 404, and a
 * live lookup from a browser without the access code gets 401 with { error, access }.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/run/[runId]/trips/[tripId]/return">) {
  const { runId, tripId } = await ctx.params;
  const run = await getRun(runId);
  // Only a live search spends SerpApi quota, so only that needs the access code: saved returns and sample or saved
  // flights stay open to everyone viewing a shared search.
  const trip = run?.trips?.find((t) => t.tripId === tripId);
  // A saved suggested trip never looks anything up (Issue 064), so it needs no code either.
  if (trip && !run?.returns?.[tripId] && trip.flight.source === "serpapi" && !isSnapshot(runId)) {
    const denied = requireAccess(request);
    if (denied) return denied;
  }
  const result = run && (await getReturnFlights(run, tripId));
  if (!result) return Response.json({ error: "This trip could not be found. Start a new search." }, { status: 404 });
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
