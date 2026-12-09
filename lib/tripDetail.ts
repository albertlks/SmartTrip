import type { TripRequest } from "@/agent/recordRequest";
import type { ReturnOption } from "@/mcp-server/lib/returnFlights";
import { formatMoney, plural } from "./format";
import type { PublicRun, PublicTrip } from "./tripRow";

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
    a.type,
    `${a.rating.toFixed(1)} ★ (${a.reviews.toLocaleString("en-US")} reviews)`,
    a.milesFromCenter !== undefined && `${a.milesFromCenter} mi from downtown (straight line)`,
  ].filter(Boolean);
  return { name: a.name, facts: facts.join(" · "), priceLevel: a.priceLevel ?? null, description: a.description ?? null };
}

/** A trip's activities; trips saved before activities existed may not have the field. */
export const activitiesOf = (trip: PublicTrip): Activity[] => trip.activities ?? [];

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

type TraceEntry = PublicRun["trace"][number];

/** One line on what a tool call did, e.g. "8 flights found", or the start of its error. */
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

export function traceSummary(entry: TraceEntry): string {
  if (entry.isError) {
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
      return `Over budget by ${formatMoney(gap)}; ${fitting === 0 ? "no option fits" : `${plural(fitting, "option")} ${fitting === 1 ? "fits" : "fit"}`}`;
    }
    case "presentTrips": {
      const trips = Array.isArray(result.trips) ? (result.trips as Record<string, unknown>[]) : [];
      const relaxed = trips.filter((t) => t.relaxedPreference).length;
      const ranked = `${plural(trips.length, "trip")} ranked and totaled`;
      return relaxed ? `${ranked}, ${relaxed} ${relaxed === 1 ? "relaxes a preference" : "relax a preference"}` : ranked;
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
