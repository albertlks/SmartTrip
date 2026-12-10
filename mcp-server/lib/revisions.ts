import { describeChange, type BudgetGap } from "./budgetGap";
import { roundMoney } from "./results";
import type { RunContext } from "./runContext";
import type { Trip } from "./trips";

// The over-budget revision loop, enforced by the server: a round starts when budgetGap runs on a trip that is over
// budget and ends at the next presentTrips call that succeeds. A run gets at most MAX_REVISION_ROUNDS rounds; each one
// is recorded as a Revision (what the trip was, what it became, what changed) so the trip page can show it.

export const MAX_REVISION_ROUNDS = 2;

/** A package as it stood before or after a revision round, by the server's totals. */
export type RevisionSide = {
  tripId: string;
  flightId: string;
  hotelId: string;
  total: number;
  withinBudget: boolean;
  /** How far over budget; 0 when it fits. */
  overBy: number;
};

export type Revision = {
  /** 1 or 2: which round of this run. */
  round: number;
  /** The trip budgetGap was asked about. */
  before: RevisionSide;
  /** The best match presentTrips showed at the end of the round. */
  after: RevisionSide;
  /** before.total - after.total; negative if the new best match costs more. */
  saves: number;
  /** What differs, in words, without prices: "flight: nonstop → 1 stop (Delta); same hotel". */
  changes: string;
  /** The preference the new best match gives up, as presentTrips recorded it. */
  relaxed?: { preference: string; how: string };
};

/** What budgetGap adds to its result about the loop. */
export type RoundInfo = {
  /** The round this call belongs to, or null when the trip already fits (no round). */
  round: number | null;
  /** Rounds this run may still start after this one. */
  roundsLeft: number;
};

/** The open round: the trip it started from, kept until presentTrips closes it. */
export type OpenRevision = { round: number; trip: Trip };

const sideOf = (trip: Trip): RevisionSide => ({
  tripId: trip.tripId,
  flightId: trip.flight.id,
  hotelId: trip.hotel.id,
  total: trip.totals.total,
  withinBudget: trip.withinBudget,
  overBy: roundMoney(Math.max(0, trip.totals.total - trip.totals.budget)),
});

/**
 * Called by budgetGap. Starts a round for an over-budget trip (or stays in the open one), or refuses with a message
 * when the run has used its rounds. A trip that fits starts nothing.
 */
export function openRound(ctx: RunContext, trip: Trip, gap: BudgetGap): { ok: true; info: RoundInfo } | { ok: false; message: string } {
  const used = ctx.revisionRounds ?? 0;
  if (gap.gap === 0) return { ok: true, info: { round: null, roundsLeft: MAX_REVISION_ROUNDS - used } };
  if (ctx.openRevision) return { ok: true, info: { round: ctx.openRevision.round, roundsLeft: MAX_REVISION_ROUNDS - used } };
  if (used >= MAX_REVISION_ROUNDS) return { ok: false, message: limitMessage(gap) };
  ctx.revisionRounds = used + 1;
  ctx.openRevision = { round: used + 1, trip };
  return { ok: true, info: { round: used + 1, roundsLeft: MAX_REVISION_ROUNDS - used - 1 } };
}

function limitMessage(gap: BudgetGap): string {
  const done = `Revision limit reached: this run has used its ${MAX_REVISION_ROUNDS} rounds of budgetGap and presentTrips. Stop revising.`;
  const cheapest = gap.cheapestPossible;
  if (!cheapest) return `${done} Nothing in your results costs less; keep the trips shown and say in your answer that nothing fits.`;
  const relaxes = cheapest.relaxes.length ? `, relaxing ${cheapest.relaxes.map((p) => `"${p}"`).join(" and ")}` : "";
  const standing =
    cheapest.gap > 0 ? `still over budget by $${cheapest.gap}; say in your answer that nothing fits and by how much` : "within budget";
  return (
    `${done} If it isn't shown first already, call presentTrips once more with the cheapest package, ${cheapest.flightId} + ` +
    `${cheapest.hotelId}${relaxes} (total $${cheapest.total}, ${standing}), first and the user's preferred trip second.`
  );
}

/** Called by presentTrips after it succeeds: closes the open round and records what changed. */
export function closeRound(ctx: RunContext, trips: Trip[]): Revision | null {
  const open = ctx.openRevision;
  if (!open || trips.length === 0) return null;
  const before = open.trip;
  const after = trips[0];
  const revision: Revision = {
    round: open.round,
    before: sideOf(before),
    after: sideOf(after),
    saves: roundMoney(before.totals.total - after.totals.total),
    changes: describeChange(before, after.flight, after.hotel, after.activities.length > 0),
    ...(after.relaxedPreference ? { relaxed: { ...after.relaxedPreference } } : {}),
  };
  ctx.revisions = [...(ctx.revisions ?? []), revision];
  ctx.openRevision = undefined;
  return revision;
}

/**
 * What presentTrips tells the agent when no trip it shows is within the budget, so the over-budget path doesn't hang
 * on the prompt alone: in the "after" evaluation the model twice answered straight away, estimating cheaper totals in
 * its own words, instead of loading the skill and asking budgetGap. Undefined when a trip fits.
 */
export function overBudgetNextStep(ctx: RunContext, trips: Trip[]): string | undefined {
  if (trips.length === 0 || trips.some((t) => t.withinBudget)) return undefined;
  const used = ctx.revisionRounds ?? 0;
  if (used >= MAX_REVISION_ROUNDS) {
    return (
      `No trip is within the budget, and this run has used its ${MAX_REVISION_ROUNDS} revision rounds. Answer now: say nothing ` +
      "fits and by how much, using only totals and gaps from presentTrips and budgetGap; never estimate other prices."
    );
  }
  const skill = ctx.skillsLoaded?.includes("over-budget-revision")
    ? "Follow the over-budget-revision skill"
    : "Load the over-budget-revision skill with loadSkill and follow it";
  return (
    `No trip is within the budget. Before answering: ${skill}, starting with budgetGap (round ${used + 1} of ` +
    `${MAX_REVISION_ROUNDS}). Never estimate prices or totals yourself.`
  );
}
