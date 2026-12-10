import { SourceBadge } from "@/components/SourceBadge";
import { Badge } from "@/components/ui/Badge";
import { traceSource } from "@/lib/freshness";
import { formatMoney, plural } from "@/lib/format";
import { activityView, assumptions, costLines, type PlanDay, traceArgs, traceRound, traceSummary, type whatChanged } from "@/lib/tripDetail";
import { budgetLabel, type PublicRun, type PublicTrip } from "@/lib/tripRow";

// The trip page's smaller sections. Each one only displays saved fields, through the helpers in lib/tripDetail.ts.

export function HotelCard({ hotel }: { hotel: PublicTrip["hotel"] }) {
  const facts = [
    hotel.area ? `${hotel.area}, ${hotel.city}` : hotel.city,
    hotel.rating && `${hotel.rating.toFixed(1)} rating${hotel.reviews ? ` (${hotel.reviews.toLocaleString("en-US")} reviews)` : ""}`,
    hotel.tier && `${hotel.tier[0].toUpperCase()}${hotel.tier.slice(1)}`,
    // Live distances are computed from coordinates, so say how they were measured.
    hotel.milesToAirport !== undefined &&
      `${hotel.milesToAirport} mi from the airport${hotel.source === "mock" ? "" : " (straight line)"}`,
  ].filter(Boolean);
  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-base font-semibold text-ink">{hotel.name}</p>
        <p className="text-ink">
          {formatMoney(hotel.pricePerNight)}/night · {plural(hotel.nights, "night")} ·{" "}
          <span className="font-semibold">{formatMoney(hotel.stayTotal)}</span>
        </p>
      </div>
      <p className="mt-1 text-muted">{facts.join(" · ")}</p>
      {hotel.notes && <p className="mt-1 text-muted">{hotel.notes}</p>}
    </div>
  );
}

/** The places the agent chose for the trip, best first, with why they're worth it. */
export function ActivityList({ activities }: { activities: PublicTrip["activities"] }) {
  return (
    <ul className="space-y-3 text-sm">
      {activities.map((a) => {
        const view = activityView(a);
        return (
          <li key={a.id}>
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-ink">{view.name}</span>
              {view.priceLevel && (
                <Badge title="Google Maps price level, not a ticket price">
                  <span className="sr-only">Price level </span>
                  {view.priceLevel}
                </Badge>
              )}
            </p>
            <p className="text-muted">{view.facts}</p>
            {view.description && <p className="text-muted">{view.description}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export function CostBreakdown({ trip }: { trip: PublicTrip }) {
  const budget = budgetLabel(trip.withinBudget, trip.totals.difference);
  return (
    <div className="text-sm">
      <dl>
        {costLines(trip).map((line) => (
          <div key={line.label} className="flex items-baseline justify-between gap-4 border-b border-line py-2">
            <dt>
              <span className="text-ink">{line.label}</span>
              {line.estimate && <span className="text-muted"> (estimate)</span>}
              <span className="block text-xs text-muted">{line.detail}</span>
            </dt>
            <dd className="tabular-nums text-ink">{formatMoney(line.amount)}</dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-4 py-2">
          <dt className="font-semibold text-ink">Total for {plural(trip.travelers, "traveler")}</dt>
          <dd className="text-lg font-semibold tabular-nums text-ink">{formatMoney(trip.totals.total)}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-muted">Your budget</dt>
          <dd className="tabular-nums text-muted">{formatMoney(trip.totals.budget)}</dd>
        </div>
      </dl>
      <div className="mt-2 flex justify-end">
        <Badge tone={budget.tone}>{budget.text}</Badge>
      </div>
    </div>
  );
}

export function Assumptions({ trip, request }: { trip: PublicTrip; request: PublicRun["request"] }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
      {assumptions(trip, request).map((a) => (
        <li key={a}>{a}</li>
      ))}
    </ul>
  );
}

/** The trip's places day by day, each day with its weather and, when the agent gave one, an indoor place for rain. */
export function DayByDay({ days }: { days: PlanDay[] }) {
  return (
    <ol className="space-y-4 text-sm">
      {days.map((day) => (
        <li key={day.date} className="border-l-2 border-line pl-3">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-ink">{day.heading}</span>
            {day.weather && <span className="tabular-nums text-muted">{day.weather}</span>}
            {day.wet && <Badge tone="warning">{day.wet}</Badge>}
          </p>
          <ol className="mt-1 space-y-1">
            {day.places.map((place) => (
              <li key={place.name}>
                <span className="text-ink">{place.name}</span>
                <span className="block text-muted">{place.facts}</span>
              </li>
            ))}
          </ol>
          {day.rainy && (
            <p className={day.wet ? "mt-1 font-medium text-ink" : "mt-1 text-muted"}>
              If it rains: {day.rainy.name}
              {day.rainy.kind && <span className="font-normal text-muted"> · {day.rainy.kind}</span>}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

/** The over-budget revision rounds that led to this trip, oldest first, ending with where the total stands now. */
export function WhatChanged({ view }: { view: NonNullable<ReturnType<typeof whatChanged>> }) {
  return (
    <div className="text-sm">
      <ol className="space-y-3">
        {view.steps.map((step) => (
          <li key={step.round} className="border-l-2 border-line pl-3">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-ink">Round {step.round}</span>
              {step.relaxed && <Badge tone="warning">Relaxed: {step.relaxed}</Badge>}
            </p>
            <ul className="mt-1 text-ink">
              {step.changes.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
            <p className="mt-1 tabular-nums text-muted">
              {step.from} → {step.to} · {step.saves}
            </p>
          </li>
        ))}
      </ol>
      <p className="mt-3 font-medium text-ink">{view.outcome}</p>
    </div>
  );
}

/** Every tool call the agent made for this search, collapsed by default. */
export function AgentTrace({ trace }: { trace: PublicRun["trace"] }) {
  return (
    <details className="group rounded-lg border border-line bg-surface shadow-card">
      <summary className="cursor-pointer list-none px-5 py-4 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="mr-2 inline-block transition-transform group-open:rotate-90">
          ›
        </span>
        How SmartTrip planned this <span className="font-normal text-muted">· {plural(trace.length, "tool call")}</span>
      </summary>
      <ol className="divide-y divide-line border-t border-line">
        {trace.map((entry, i) => (
          <li key={i} className="px-5 py-3 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-xs text-muted">Step {entry.step}</span>
              <code className="font-mono text-ink">{entry.name}</code>
              {traceRound(entry) !== null && <Badge tone="accent">Round {traceRound(entry)}</Badge>}
              {entry.isError && <Badge tone="danger">Error</Badge>}
              {!entry.isError && traceSource(entry.result) && <SourceBadge freshness={traceSource(entry.result)!} />}
              <span className="ml-auto text-xs tabular-nums text-muted">{entry.ms} ms</span>
            </div>
            <p className="mt-1 text-muted">{traceSummary(entry)}</p>
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-accent">Arguments</summary>
              <pre className="mt-1 overflow-x-auto rounded-md bg-raised p-3 font-mono text-xs text-ink">{traceArgs(entry)}</pre>
            </details>
          </li>
        ))}
      </ol>
    </details>
  );
}
