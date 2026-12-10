// Pass/fail checks for the evaluation set (data/eval/cases.json). Each reads only structured fields of an agent run
// (status, the recorded request, the presented trips, the tool trace), never the agent's prose.
import type { AgentResult } from "../agent/runAgent";

type Turn = { turn?: number; needs?: string };
export type Check = Turn &
  (
    | { check: "status"; is: AgentResult["status"] }
    | { check: "request"; field: "departDate" | "returnDate" | "travelers" | "budget" | "destinationsFromIdeas"; equals: unknown }
    | { check: "tripsGo"; origin: string; destinations: string[] }
    | { check: "bestMatchFits" }
    | { check: "bestMatchStops"; equals: number }
    | { check: "allOverBudget" }
    | { check: "cheapestFirst" }
    | { check: "tripsTravelers"; equals: number }
    | { check: "bestMatchHotelMiles"; max: number }
    | { check: "bestMatchHotelRating"; min: number }
    | { check: "bestMatchActivities"; min: number }
    | { check: "bestMatchRelaxed"; preference: string }
    | { check: "revisionRounds"; min: number; max: number }
    | { check: "bestMatchDayPlan"; maxPerDay: number }
    | { check: "toolCalled"; tool: string; withArgs?: Record<string, unknown> }
    | { check: "toolNotCalled"; tool: string }
  );

export type EvalCase = { id: string; title: string; message: string; answer?: string; checks: Check[] };
export type CheckResult = { name: string; pass: boolean; detail: string; needs?: string };

/** The run a check reads: the turn it names (1-based), or the last one. */
const runFor = (check: Check, turns: AgentResult[]) => turns[(check.turn ?? turns.length) - 1];

const argsOf = (text: string): Record<string, unknown> => {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** A short readable name for a check, used in the results table. */
export function checkName(c: Check): string {
  const turn = c.turn ? ` (turn ${c.turn})` : "";
  switch (c.check) {
    case "status":
      return `status is ${c.is}${turn}`;
    case "request":
      return `request ${c.field} = ${JSON.stringify(c.equals)}${turn}`;
    case "tripsGo":
      return `trips go ${c.origin} to ${c.destinations.join("/")}${turn}`;
    case "bestMatchFits":
      return `best match fits the budget${turn}`;
    case "bestMatchStops":
      return `best match has ${c.equals} stop${c.equals === 1 ? "" : "s"}${turn}`;
    case "allOverBudget":
      return `every trip marked over budget${turn}`;
    case "cheapestFirst":
      return `cheapest trip first${turn}`;
    case "tripsTravelers":
      return `trips are for ${c.equals} travelers${turn}`;
    case "bestMatchHotelMiles":
      return `best match hotel within ${c.max} mi of downtown${turn}`;
    case "bestMatchHotelRating":
      return `best match hotel rated at least ${c.min}${turn}`;
    case "bestMatchActivities":
      return `best match has at least ${c.min} activities${turn}`;
    case "bestMatchRelaxed":
      return `best match records "${c.preference}" as relaxed${turn}`;
    case "revisionRounds":
      return `${c.min} to ${c.max} revision rounds recorded${turn}`;
    case "bestMatchDayPlan":
      return `best match has a day plan, at most ${c.maxPerDay} places a day${turn}`;
    case "toolCalled":
      return `calls ${c.tool}${c.withArgs ? ` with ${JSON.stringify(c.withArgs)}` : ""}${turn}`;
    case "toolNotCalled":
      return `doesn't call ${c.tool}${turn}`;
  }
}

/** Grades one check against the runs of a case (one per turn). */
export function grade(c: Check, turns: AgentResult[]): CheckResult {
  const run = runFor(c, turns);
  const result = (pass: boolean, detail: string): CheckResult => ({ name: checkName(c), pass, detail, ...(c.needs ? { needs: c.needs } : {}) });
  if (!run) return result(false, c.turn ? `no turn ${c.turn}` : "no run");
  const trips = run.trips ?? [];
  const best = trips[0];
  switch (c.check) {
    case "status":
      return result(run.status === c.is, `status ${run.status}`);
    case "request": {
      const value = run.request?.[c.field];
      return result(JSON.stringify(value) === JSON.stringify(c.equals), `got ${JSON.stringify(value)}`);
    }
    case "tripsGo": {
      const routes = trips.map((t) => `${t.flight.origin}-${t.flight.destination}`);
      const ok = trips.length > 0 && trips.every((t) => t.flight.origin === c.origin && c.destinations.includes(t.flight.destination));
      return result(ok, routes.length ? routes.join(", ") : "no trips");
    }
    case "bestMatchFits":
      return result(Boolean(best?.withinBudget), best ? `total ${best.totals.total}, budget ${best.totals.budget}` : "no trips");
    case "bestMatchStops":
      return result(best?.flight.stops === c.equals, best ? `${best.flight.stops} stops` : "no trips");
    case "allOverBudget":
      return result(trips.length > 0 && trips.every((t) => !t.withinBudget), trips.map((t) => (t.withinBudget ? "fits" : "over")).join(", ") || "no trips");
    case "cheapestFirst": {
      const totals = trips.map((t) => t.totals.total);
      return result(totals.length > 0 && totals[0] === Math.min(...totals), totals.join(", ") || "no trips");
    }
    case "tripsTravelers":
      return result(trips.length > 0 && trips.every((t) => t.travelers === c.equals), trips.map((t) => t.travelers).join(", ") || "no trips");
    case "bestMatchActivities": {
      // Runs saved before Issue 045 have no activities field on their trips' records at all.
      const count = (best?.activities as unknown[] | undefined)?.length ?? 0;
      return result(count >= c.min, best ? `${count} activities` : "no trips");
    }
    case "bestMatchRelaxed": {
      // Runs saved before Issue 048 have no relaxedPreference on their trips.
      const relaxed = best?.relaxedPreference?.preference;
      return result(relaxed?.trim().toLowerCase() === c.preference.toLowerCase(), best ? (relaxed ? `relaxed "${relaxed}"` : "nothing recorded") : "no trips");
    }
    case "revisionRounds": {
      // Runs saved before Issue 053 have no revisions field.
      const rounds = (run.revisions as AgentResult["revisions"] | undefined) ?? [];
      const steps = rounds.map((r) => `${r.before.flightId}+${r.before.hotelId} → ${r.after.flightId}+${r.after.hotelId}`);
      return result(rounds.length >= c.min && rounds.length <= c.max, rounds.length ? steps.join(", ") : "no revisions");
    }
    case "bestMatchDayPlan": {
      // Runs saved before Issue 055 have no dayPlan on their trips.
      const days = (best?.dayPlan as NonNullable<typeof best>["dayPlan"] | undefined) ?? [];
      const counts = days.map((d) => d.activityIds.length);
      return result(days.length > 0 && counts.every((n) => n <= c.maxPerDay), best ? (days.length ? `${days.length} days: ${counts.join(", ")} places` : "no day plan") : "no trips");
    }
    case "bestMatchHotelMiles": {
      const miles = best?.hotel.milesToDowntown;
      return result(miles !== undefined && miles <= c.max, best ? `${miles ?? "unknown"} mi (${best.hotel.name})` : "no trips");
    }
    case "bestMatchHotelRating": {
      const rating = best?.hotel.rating;
      return result(rating !== undefined && rating >= c.min, best ? `${rating ?? "unrated"} (${best.hotel.name})` : "no trips");
    }
    case "toolCalled": {
      const calls = run.trace.filter((e) => e.name === c.tool && !e.isError);
      const matching = calls.filter((e) => {
        const args = argsOf(e.args);
        return Object.entries(c.withArgs ?? {}).every(([k, v]) => JSON.stringify(args[k]) === JSON.stringify(v));
      });
      return result(matching.length > 0, calls.length ? calls.map((e) => e.args).join(" | ") : `${c.tool} not called`);
    }
    case "toolNotCalled": {
      const calls = run.trace.filter((e) => e.name === c.tool).length;
      return result(calls === 0, `${calls} call(s)`);
    }
  }
}
