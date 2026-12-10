import type { TripRequest } from "@/agent/recordRequest";
import type { ReturnOption } from "@/mcp-server/lib/returnFlights";
// Types only: ReturnFlights (a client component) imports this file, so nothing from the server code may come with it.
import type { Revision } from "@/mcp-server/lib/revisions";
import { formatDay, formatMoney, plural } from "./format";
import { weatherView } from "./weatherView";
import { budgetLabel, type PublicRun, type PublicTrip } from "./tripRow";

// What the trip detail page shows besides the flight itself, worked out from saved fields only.

export type CostLine = { label: string; detail: string; amount: number; estimate?: boolean };

/** The trip's total, line by line. The amounts are the saved totals, so they add up to what the results row shows. */
export function costLines(trip: PublicTrip): CostLine[] {
  const { flight, hotel, totals, travelers } = trip;
  const lines: CostLine[] = [
    { label: "Flights", detail: `${formatMoney(flight.price)} round trip × ${plural(travelers, "traveler")}`, amount: totals.flights },
    { label: "Hotel", detail: `${formatMoney(hotel.pricePerNight)}/night × ${plural(hotel.nights, "night")}`, amount: totals.hotel },
    { label: "Airport rides", detail: "Rideshare to and from the hotel", amount: totals.transport, estimate: true },
  ];
  if (totals.activityAllowance > 0) {
    const perDay = allowancePerDay(trip);
    lines.push({
      label: "Activities",
      detail: `${perDay === null ? "Daily allowance" : `${formatMoney(perDay)} per person per day`} × ${plural(travelers, "traveler")} × ${plural(hotel.nights, "night")}`,
      amount: totals.activityAllowance,
      estimate: true,
    });
  }
  return lines;
}

/**
 * The daily amount behind a trip's activity allowance, worked out from the saved total (allowance = per day x travelers
 * x nights), so nothing new needs saving. Null when there is no allowance.
 */
export function allowancePerDay(trip: PublicTrip): number | null {
  const { totals, travelers, hotel } = trip;
  if (totals.activityAllowance <= 0 || travelers < 1 || hotel.nights < 1) return null;
  return Math.round((totals.activityAllowance / (travelers * hotel.nights)) * 100) / 100;
}

type Activity = PublicTrip["activities"][number];

/** How one place reads on the trip page. Every value comes from the saved record; the price level only if Google gave one. */
export function activityView(a: Activity): { name: string; facts: string; priceLevel: string | null; description: string | null } {
  const facts = [
    // Google's own categories say more than its generic type ("Art museum, Park" rather than "Tourist attraction").
    a.categories?.length ? a.categories.slice(0, 2).join(", ") : a.type,
    `${a.rating.toFixed(1)} ★ (${a.reviews.toLocaleString("en-US")} reviews)`,
    a.milesFromCenter !== undefined && `${a.milesFromCenter} mi from downtown (straight line)`,
  ].filter(Boolean);
  return { name: a.name, facts: facts.join(" · "), priceLevel: a.priceLevel ?? null, description: a.description ?? null };
}

/** A trip's activities; trips saved before activities existed may not have the field. */
export const activitiesOf = (trip: PublicTrip): Activity[] => trip.activities ?? [];

/** Rain worth planning around: a forecast chance of 50% or more, or a tenth of an inch on the same date last year. */
const WET_CHANCE = 50;
const WET_INCHES = 0.1;

export type PlanDay = {
  date: string;
  /** "Fri, Dec 11" */
  heading: string;
  /** "55° / 44° · 0.58 in", from the trip's saved weather for that date; null when there is none. */
  weather: string | null;
  /** "Rain likely" (forecast) or "Rained last year" when the day is wet enough to plan around; null otherwise. */
  wet: string | null;
  places: ReturnType<typeof activityView>[];
  /** The indoor place to swap in if it rains, with what kind of place it is; null when the agent gave none. */
  rainy: { name: string; kind: string | null } | null;
};

/** The trip's activities day by day (Issue 055), with each day's weather; null for trips without a day plan. */
export function dayByDay(trip: Pick<PublicTrip, "activities" | "dayPlan" | "weather">): PlanDay[] | null {
  if (!trip.dayPlan?.length) return null;
  const byId = new Map(activitiesOf(trip as PublicTrip).map((a) => [a.id, a]));
  const days = trip.weather && "days" in trip.weather ? trip.weather.days : [];
  const view = weatherView(trip.weather);
  const shown = view.kind === "days" ? view.days : [];
  return trip.dayPlan.map((day) => {
    const w = days.find((d) => d.date === day.date);
    const v = shown.find((d) => d.date === day.date);
    const wet = !w
      ? null
      : w.basis === "forecast"
        ? (w.rainChance ?? 0) >= WET_CHANCE ? "Rain likely" : null
        : (w.rainInches ?? 0) >= WET_INCHES ? "Rained last year" : null;
    return {
      date: day.date,
      heading: formatDay(day.date),
      weather: v ? `${v.high} / ${v.low}${v.rain ? ` · ${v.rain}` : ""}` : null,
      wet,
      places: day.activityIds.flatMap((id) => (byId.has(id) ? [activityView(byId.get(id)!)] : [])),
      rainy: day.rainyDay ? { name: day.rainyDay.name, kind: day.rainyDay.categories?.[0] ?? day.rainyDay.type ?? null } : null,
    };
  });
}

/** Plain statements of what the total takes for granted. Each comes from a field, never from the agent's text. */
/** "1 stop via SFO" without a trailing period, so it can end a sentence. */
const phrase = (text: string) => text.trim().replace(/\.+$/, "");

/** The note a trip with a relaxed preference shows near its top, from the saved fields only; null when none. */
export function relaxedNote(trip: Pick<PublicTrip, "relaxedPreference">): { title: string; body: string } | null {
  const relaxed = trip.relaxedPreference;
  if (!relaxed) return null;
  return { title: `You asked for "${relaxed.preference}"`, body: `This trip relaxes it: ${phrase(relaxed.how)}.` };
}

const sameText = (a: string, b: string) => phrase(a).toLowerCase() === phrase(b).toLowerCase();

/**
 * What the trip assumes: the agent's own assumptions first (Issue 048; none in older runs), then the relaxed
 * preference, then the server's standard ones. An agent assumption that repeats a standard one is shown once.
 */
export function assumptions(trip: PublicTrip, request: TripRequest | null): string[] {
  const standard = standardAssumptions(trip, request);
  const fromAgent = (trip.assumptions ?? []).filter((a) => !standard.some((s) => sameText(a, s)));
  const relaxed = trip.relaxedPreference ? [`Relaxed "${trip.relaxedPreference.preference}" for this trip: ${phrase(trip.relaxedPreference.how)}.`] : [];
  return [...new Set([...fromAgent, ...relaxed, ...standard])];
}

function standardAssumptions(trip: PublicTrip, request: TripRequest | null): string[] {
  const list = [
    "Flight prices are round-trip fares per person: the return flight is included.",
    "Airport rides are an estimate for a rideshare between the airport and the hotel, both ways.",
    "Hotel prices may not include taxes and resort fees.",
  ];
  if (request?.travelersDefaulted) list.push("You didn't say how many people are going, so this assumes 1 traveler.");
  if (trip.travelers >= 3) list.push(`The hotel price is for one room; a group of ${trip.travelers} may need more.`);
  if (request?.destinationsFromIdeas) list.push("SmartTrip suggested this destination from its list of popular destinations.");
  if (trip.sources.flight === "mock") list.push("Flights are sample data, not live prices.");
  if (trip.sources.flight === "fixture") list.push("Flights come from a saved Google Flights search, not today's prices.");
  if (trip.sources.hotel === "mock") list.push("Hotels are sample data, not live prices.");
  if (trip.sources.hotel === "fixture") list.push("Hotels come from a saved Google Hotels search, not today's prices.");
  const perDay = allowancePerDay(trip);
  if (perDay !== null) {
    list.push(`Activities use an allowance of ${formatMoney(perDay)} per person per day, not ticket prices: Google Maps doesn't list prices.`);
  }
  if (activitiesOf(trip)[0]?.source === "fixture") list.push("Activities come from a saved Google Maps search, not today's results.");
  return list;
}

/** One revision round as the "What changed" card shows it. */
export type RevisionStep = {
  round: number;
  /** What differs, one part each: "Flight: nonstop → 1 stop (Delta)", "Same hotel". */
  changes: string[];
  /** The preference this round gave up, if any. */
  relaxed: string | null;
  /** "$1,666 ($516 over budget)" before and after the round, from the server's totals. */
  from: string;
  to: string;
  /** "Saves $535", or "Costs $20 more" when the new best match is dearer. */
  saves: string;
};

const sideText = (side: Revision["before"]) =>
  `${formatMoney(side.total)} (${side.overBy > 0 ? `${formatMoney(side.overBy)} over budget` : "within budget"})`;
const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const samePackage = (trip: Pick<PublicTrip, "flight" | "hotel">, side: Revision["before"]) =>
  trip.flight.id === side.flightId && trip.hotel.id === side.hotelId;

/**
 * The over-budget revision rounds (Issue 053) behind a trip, for the trip the last round ended with; null for every
 * other trip and for runs saved before revisions were recorded. Every amount is a saved server total.
 */
export function whatChanged(
  revisions: Revision[] | undefined,
  trip: Pick<PublicTrip, "flight" | "hotel" | "withinBudget" | "totals">,
): { steps: RevisionStep[]; outcome: string } | null {
  const last = revisions?.at(-1);
  if (!revisions || !last || !samePackage(trip, last.after)) return null;
  const steps = revisions.map((r) => ({
    round: r.round,
    changes: r.changes.split(";").map((part) => capitalized(part.trim())).filter(Boolean),
    relaxed: r.relaxed?.preference ?? null,
    from: sideText(r.before),
    to: sideText(r.after),
    saves: r.saves >= 0 ? `Saves ${formatMoney(r.saves)}` : `Costs ${formatMoney(-r.saves)} more`,
  }));
  const rounds = plural(revisions.length, "round");
  const outcome = trip.withinBudget
    ? `${budgetLabel(true, trip.totals.difference).text} after ${rounds}.`
    : `Still ${formatMoney(Math.abs(trip.totals.difference))} over budget after ${rounds}.`;
  return { steps, outcome };
}

/**
 * For the trip the revisions started from (shown again, usually second, so the user can see the trade-off): the tripId
 * of the trip they led to. Null for any other trip, or when that trip isn't shown.
 */
export function revisedInto(
  revisions: Revision[] | undefined,
  trip: Pick<PublicTrip, "flight" | "hotel">,
  shown: Pick<PublicTrip, "tripId" | "flight" | "hotel">[],
): string | null {
  const first = revisions?.[0];
  const last = revisions?.at(-1);
  if (!first || !last || !samePackage(trip, first.before) || samePackage(trip, last.after)) return null;
  return shown.find((t) => samePackage(t, last.after))?.tripId ?? null;
}

type TraceEntry = PublicRun["trace"][number];

const resultOf = (entry: Pick<TraceEntry, "result">): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(entry.result);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/**
 * The revision round a step belongs to: the budgetGap call that started it or the presentTrips call that ended it.
 * Null for other steps and for runs saved before rounds were recorded.
 */
export function traceRound(entry: Pick<TraceEntry, "name" | "result" | "isError">): number | null {
  if (entry.isError) return null;
  const result = resultOf(entry);
  const round = entry.name === "budgetGap" ? result?.round : entry.name === "presentTrips" ? (result?.revision as { round?: unknown } | undefined)?.round : null;
  return typeof round === "number" ? round : null;
}

/** The skill a loadSkill step asked for, from its arguments; null for other steps or unreadable arguments. */
function skillName(entry: Pick<TraceEntry, "name" | "args">): string | null {
  if (entry.name !== "loadSkill") return null;
  try {
    const name = (JSON.parse(entry.args) as { name?: unknown }).name;
    return typeof name === "string" && name.trim() ? name.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The skills the agent loaded during a run, in order, once each; none for older runs. */
export function skillsUsed(trace: Pick<TraceEntry, "name" | "args" | "isError">[]): string[] {
  return [...new Set(trace.filter((e) => !e.isError).map(skillName).filter((n) => n !== null))];
}

/** One line on what a tool call did, e.g. "8 flights found", or the start of its error. */
export function traceSummary(entry: TraceEntry): string {
  if (entry.isError) {
    const limit = /^Revision limit reached: this run has used its (\d+) rounds/.exec(entry.result);
    if (limit) return `Revision limit reached (${limit[1]} rounds): stopped revising`;
    const first = entry.result.split("\n")[0];
    return first.length > 160 ? `${first.slice(0, 157)}…` : first;
  }
  // A skill's instructions are plain text, not JSON.
  const skill = skillName(entry);
  if (skill) return /already loaded/.test(entry.result.split("\n")[0]) ? `Skill ${skill} was already loaded` : `Loaded skill ${skill}`;
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(entry.result) as Record<string, unknown>;
  } catch {
    return "Done";
  }
  const count = (key: string) => (Array.isArray(result[key]) ? (result[key] as unknown[]).length : undefined);
  switch (entry.name) {
    case "recordRequest": {
      const missing = Array.isArray(result.missing) ? (result.missing as string[]) : [];
      return missing.length ? `Recorded the request; missing ${missing.join(", ")}` : "Recorded the request";
    }
    case "searchFlights":
      return plural(Number(result.count ?? count("results") ?? 0), "flight") + " found";
    case "searchHotels":
      return plural(Number(result.count ?? count("results") ?? 0), "hotel") + " found";
    case "searchActivities":
      return plural(Number(result.count ?? count("results") ?? 0), "place") + " found";
    case "lookupAirport":
      return plural(count("results") ?? 0, "airport") + " found";
    case "budgetGap": {
      const gap = Number(result.gap ?? 0);
      if (gap <= 0) return "Within budget";
      const fitting = Array.isArray(result.options) ? (result.options as { fits?: boolean }[]).filter((o) => o.fits).length : 0;
      const fits = fitting === 0 ? "no option fits" : `${plural(fitting, "option")} ${fitting === 1 ? "fits" : "fit"}`;
      // Runs saved before Issue 053 have no round.
      const { round, roundsLeft } = result;
      const prefix = typeof round === "number" && typeof roundsLeft === "number" ? `Round ${round} of ${round + roundsLeft}: over` : "Over";
      return `${prefix} budget by ${formatMoney(gap)}; ${fits}`;
    }
    case "presentTrips": {
      const trips = Array.isArray(result.trips) ? (result.trips as Record<string, unknown>[]) : [];
      const relaxed = trips.filter((t) => t.relaxedPreference).length;
      const ranked = `${plural(trips.length, "trip")} ranked and totaled`;
      const shown = relaxed ? `${ranked}, ${relaxed} ${relaxed === 1 ? "relaxes a preference" : "relax a preference"}` : ranked;
      const revision = result.revision as { round?: unknown; changes?: unknown } | undefined;
      return typeof revision?.round === "number" && typeof revision.changes === "string" ? `${shown} · ends round ${revision.round}: ${revision.changes}` : shown;
    }
    default:
      return "Done";
  }
}

/** Pretty-printed arguments, or the raw text when the model sent invalid JSON. */
export function traceArgs(entry: TraceEntry): string {
  try {
    return JSON.stringify(JSON.parse(entry.args), null, 2);
  } catch {
    return entry.args;
  }
}

/**
 * A return option's price against the fare already in the total. SerpApi prices each return as the round-trip fare
 * for the pair, so the cheapest usually equals it.
 */
export function returnPriceLabel(option: Pick<ReturnOption, "price">, includedFare: number): { text: string; included: boolean } {
  const diff = option.price - includedFare;
  if (diff === 0) return { text: "Included in your total", included: true };
  return diff > 0
    ? { text: `+${formatMoney(diff)} per person`, included: false }
    : { text: `${formatMoney(-diff)} less per person`, included: false };
}

export type ReturnMode = "saved" | "auto" | "click";

/**
 * When the trip page loads return flights: already saved, or free to fetch (fixture or sample flights) loads on open;
 * a live flight waits for a click, so opening a trip never spends a SerpApi search by itself.
 */
export function returnMode(run: PublicRun, trip: PublicTrip): ReturnMode {
  if (run.returns?.[trip.tripId]) return "saved";
  return trip.flight.source === "serpapi" ? "click" : "auto";
}
