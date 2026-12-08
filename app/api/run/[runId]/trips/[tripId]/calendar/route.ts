import { getRun, publicRun } from "@/agent/runStore";
import { getAirport } from "@/mcp-server/lib/data";
import { zonesFor } from "@/lib/airportZone";
import { calendarFileName, includedReturn, tripCalendar } from "@/lib/calendar";
import { placeName, shownTrips } from "@/lib/tripRow";

/**
 * One trip as a calendar file (.ics). Read-only: built from the saved run, with no model call and no SerpApi search,
 * so a GET is safe. Unknown runs and trips are 404.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/run/[runId]/trips/[tripId]/calendar">) {
  const { runId, tripId } = await ctx.params;
  const saved = await getRun(runId);
  const run = saved && publicRun(saved);
  const trip = run && shownTrips(run).trips.find((t) => t.tripId === tripId);
  if (!run || !trip) return Response.json({ error: "This trip could not be found. Start a new search." }, { status: 404 });

  const returns = run.returns?.[tripId] ?? null;
  const flights = [trip.flight, includedReturn(returns, trip.flight.price)].filter((f) => f !== null);
  const codes = flights.flatMap((f) => [f.origin, f.destination, ...f.segments.flatMap((s) => [s.from, s.to])]);
  const body = tripCalendar({
    runId: run.runId,
    trip,
    returns,
    returnDate: trip.flight.returnDate ?? run.request?.returnDate ?? trip.hotel.checkOut,
    place: placeName(trip, (await getAirport(trip.destination))?.city),
    zoneOf: await zonesFor(codes),
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${calendarFileName(trip)}"`,
      "Cache-Control": "no-store",
    },
  });
}
