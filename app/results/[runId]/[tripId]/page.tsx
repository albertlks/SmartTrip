import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { getRun, publicRun } from "@/agent/runStore";
import { getAirport } from "@/mcp-server/lib/data";
import { FlightSegments } from "@/components/trip/FlightSegments";
import { PriceInsight } from "@/components/trip/PriceInsight";
import { ReturnFlights } from "@/components/trip/ReturnFlights";
import { SavedSearchNote } from "@/components/results/SavedSearchNote";
import { SNAPSHOT_RETURNS } from "@/agent/snapshotStore";
import { WeatherStrip } from "@/components/trip/WeatherStrip";
import { SourceBadge } from "@/components/SourceBadge";
import { freshness, weatherFreshness, type Freshness } from "@/lib/freshness";
import { ActivityList, AgentTrace, Assumptions, CostBreakdown, DayByDay, HotelCard, WhatChanged } from "@/components/trip/TripSections";
import { Badge } from "@/components/ui/Badge";
import { buttonClass } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { calendarFileName } from "@/lib/calendar";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { WarningNote } from "@/components/ui/States";
import { formatDay, formatDayRange, formatMoney, plural } from "@/lib/format";
import { activitiesOf, dayByDay, relaxedNote, returnMode, revisedInto, skillsUsed, whatChanged } from "@/lib/tripDetail";
import { budgetLabel, placeName, priceLevelView, shownTrips } from "@/lib/tripRow";

export const metadata: Metadata = { title: "Trip details" };

function Section({ title, source, children }: { title: string; source?: Freshness; children: ReactNode }) {
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{title}</h2>
        {source && <SourceBadge freshness={source} />}
      </div>
      {children}
    </Card>
  );
}

/** Reads the run and trip for this URL; both are only known at request time, so this streams in behind Suspense. */
async function Trip({ params }: { params: PageProps<"/results/[runId]/[tripId]">["params"] }) {
  const { runId, tripId } = await params;
  // Badges say how old the data is, so this renders per request.
  await connection();
  const now = new Date().getTime();
  const saved = await getRun(runId);
  if (!saved) notFound();
  const run = publicRun(saved);
  const savedAt = run.savedSearch?.capturedAt;
  const { trips, unconfirmed } = shownTrips(run);
  const shown = trips.find((t) => t.tripId === tripId);
  if (!shown) notFound();
  const place = placeName(shown, (await getAirport(shown.destination))?.city);
  const budget = budgetLabel(shown.withinBudget, shown.totals.difference);
  const priceLevel = priceLevelView(shown.flight.priceInsights);
  const activities = activitiesOf(shown);
  const days = dayByDay(shown);
  const relaxed = relaxedNote(shown);
  const skills = skillsUsed(run.trace);
  const changed = whatChanged(run.revisions, shown);
  const revisedTripId = revisedInto(run.revisions, shown, trips);
  const returnDate = shown.flight.returnDate ?? run.request?.returnDate ?? shown.hotel.checkOut;

  return (
    <>
      <p className="text-sm">
        <Link href={`/results/${run.runId}`} className="text-accent hover:underline">
          ← All trips
        </Link>
      </p>
      {savedAt && <SavedSearchNote capturedAt={savedAt} departDate={shown.flight.departDate} returnDate={returnDate} className="mt-3" />}
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{place}</h1>
            {shown.bestMatch && <Badge tone="accent">Best match</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted">
            {formatDayRange(shown.flight.departDate, returnDate)} · {plural(shown.travelers, "traveler")} · from{" "}
            {shown.flight.origin}
          </p>
        </div>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <p className="text-2xl font-semibold text-ink">{formatMoney(shown.totals.total)}</p>
          <Badge tone={budget.tone}>{budget.text}</Badge>
          {/* A plain download link: the route reads the saved run, so return flights fetched on this page are included. */}
          <a
            href={`/api/run/${run.runId}/trips/${shown.tripId}/calendar`}
            download={calendarFileName(shown)}
            className={cx(buttonClass({ variant: "secondary" }), "mt-2")}
          >
            Add to calendar (.ics)
          </a>
        </div>
      </div>
      <p className="mt-3 text-sm text-ink">{shown.reason}</p>
      {relaxed && (
        <WarningNote title={relaxed.title} className="mt-4">
          {relaxed.body}
        </WarningNote>
      )}
      {revisedTripId && (
        <p className="mt-4 text-sm text-muted">
          SmartTrip started from this trip and revised it to lower the total.{" "}
          <Link href={`/results/${run.runId}/${revisedTripId}`} className="text-accent hover:underline">
            See the revised trip
          </Link>
        </p>
      )}
      {changed && (
        <div className="mt-4">
          <Section title="What changed">
            <WhatChanged view={changed} />
          </Section>
        </div>
      )}
      {unconfirmed && (
        <WarningNote title="From a search that stopped before it finished" className="mt-4">
          The total is computed from real search results, but the search may not have finished comparing options.
        </WarningNote>
      )}

      {/* minmax(0, 1fr): the weather cards scroll inside their section instead of widening the page. */}
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <Section
            title={`Outbound · ${formatDay(shown.flight.departDate)}`}
            source={freshness(shown.flight.source, shown.flight.cache, shown.flight.fetchedAt, now, savedAt)}
          >
            <FlightSegments flight={shown.flight} />
            {priceLevel && <PriceInsight view={priceLevel} />}
          </Section>
          {shown.weather && (
            <Section title="Weather" source={"basis" in shown.weather ? weatherFreshness(shown.weather.basis) : undefined}>
              <WeatherStrip weather={shown.weather} />
            </Section>
          )}
          <Section title="Return">
            <ReturnFlights
              runId={run.runId}
              tripId={shown.tripId}
              returnDate={returnDate}
              includedFare={shown.flight.price}
              mode={returnMode(run, shown)}
              initial={run.returns?.[shown.tripId] ?? (savedAt ? { error: SNAPSHOT_RETURNS } : null)}
              renderedAt={now}
              savedAt={savedAt}
            />
          </Section>
          <Section
            title={`Hotel · ${plural(shown.hotel.nights, "night")}`}
            source={freshness(shown.hotel.source, shown.hotel.cache, shown.hotel.fetchedAt, now, savedAt)}
          >
            <HotelCard hotel={shown.hotel} />
          </Section>
          {activities.length > 0 && (
            <Section
              title={days ? `Day by day · ${plural(activities.length, "place")}` : `Things to do · ${plural(activities.length, "place")}`}
              source={freshness(activities[0].source, activities[0].cache, activities[0].fetchedAt, now, savedAt)}
            >
              {days ? <DayByDay days={days} /> : <ActivityList activities={activities} />}
            </Section>
          )}
        </div>
        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Section title="Cost">
            <CostBreakdown trip={shown} />
          </Section>
          <Section title="Assumptions">
            <Assumptions trip={shown} request={run.request} />
          </Section>
        </div>
      </div>

      {skills.length > 0 && (
        <p className="mt-4 text-sm text-muted">
          Skills used: <span className="text-ink">{skills.join(", ")}</span>
        </p>
      )}
      <div className="mt-4">
        <AgentTrace trace={run.trace} />
      </div>
    </>
  );
}

function TripSkeleton() {
  return (
    <div aria-hidden="true">
      <Skeleton className="h-4 w-20" />
      <Skeleton className="mt-4 h-8 w-48" />
      <Skeleton className="mt-2 h-4 w-64" />
      <div className="mt-6 grid gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-4">
          <Skeleton className="h-40" />
          <Skeleton className="h-32" />
          <Skeleton className="h-24" />
        </div>
        <Skeleton className="h-64" />
      </div>
    </div>
  );
}

export default function TripPage({ params }: PageProps<"/results/[runId]/[tripId]">) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
      <Suspense fallback={<TripSkeleton />}>
        <Trip params={params} />
      </Suspense>
    </main>
  );
}
