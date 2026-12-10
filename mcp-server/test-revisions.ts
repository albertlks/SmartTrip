// Run with: npx tsx mcp-server/test-revisions.ts
// No API calls: the over-budget revision loop on hand-made flight and hotel records. budgetGap is called through its
// tool handler (it opens rounds and refuses a third); presentTrips' closing step is closeRound on buildTrips' trips,
// as the tool does after it succeeds. The agent test covers the same loop through runAgent.
import type { HotelRecord } from "./lib/data";
import type { FlightRecord } from "./lib/flightProviders";
import { PRICE_IN_TEXT } from "./lib/results";
import { closeRound, MAX_REVISION_ROUNDS, overBudgetNextStep } from "./lib/revisions";
import { newRunContext, type RunContext } from "./lib/runContext";
import { buildTrips, type TripChoice } from "./lib/trips";
import { registerBudgetGap } from "./tools/budgetGap";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}
const same = (name: string, actual: unknown, expected: unknown) =>
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

const flight = (id: string, price: number, stops: number, airline: string): FlightRecord => ({
  kind: "flight",
  id,
  source: "mock",
  tripType: "round trip",
  origin: "HNL",
  destination: "SEA",
  departDate: "2026-12-11",
  returnDate: "2026-12-15",
  stops,
  segments: [],
  layovers: [],
  redEye: false,
  airline,
  price,
});
const hotel = (id: string, name: string, pricePerNight: number, milesToAirport: number): HotelRecord => ({
  kind: "hotel",
  id,
  source: "mock",
  destination: "SEA",
  name,
  city: "Seattle",
  pricePerNight,
  milesToAirport,
  checkIn: "2026-12-11",
  checkOut: "2026-12-15",
  nights: 4,
  guests: 2,
  stayTotal: pricePerNight * 4,
});

// The relax-one-step situation from test-budget-gap: fN + hA is $1,666, f1 + hB $1,081, f2 + hB $931.
const records = [flight("fN", 520, 0, "Alaska"), flight("f1", 385, 1, "Delta"), flight("f2", 310, 2, "United"), hotel("hA", "Pike Place Inn", 135, 14), hotel("hB", "Capitol Hill Hostel", 55, 15)];
const relaxed = { preference: "nonstop", how: "1 stop on Delta" };

type Result = { isError?: boolean; content: { text: string }[] };
function context(budget: number) {
  const ctx: RunContext = newRunContext();
  for (const r of records) ctx.results.set(r.id, r);
  ctx.request = { travelers: 2, budget, departDate: "2026-12-11", returnDate: "2026-12-15", originCodes: ["HNL"], destinationCodes: [["SEA"]], preferences: ["nonstop"] };
  let handler: ((args: { tripId?: string }) => Promise<Result>) | null = null;
  registerBudgetGap({ registerTool: (_n: string, _d: unknown, h: typeof handler) => (handler = h) } as never, ctx);
  const gap = async () => {
    const r = await handler!({});
    return r.isError ? { error: r.content[0].text } : (JSON.parse(r.content[0].text) as { gap: number; round: number | null; roundsLeft: number });
  };
  /** What presentTrips does: build the trips, then close the open round. */
  const present = (...choices: Omit<TripChoice, "reason">[]) => {
    ctx.trips = buildTrips(
      choices.map((c) => ({ ...c, reason: "Test." })),
      budget,
      2,
      ctx,
    );
    return closeRound(ctx, ctx.trips);
  };
  return { ctx, gap, present };
}

// ---- one round: over budget, budgetGap, presentTrips ----
const one = context(1150);
same("presenting before any budgetGap records nothing", one.present({ flightId: "fN", hotelId: "hA" }), null);
const first = await one.gap();
same("budgetGap on an over-budget trip starts round 1 of 2", "error" in first ? first : [first.round, first.roundsLeft], [1, 1]);
const again = await one.gap();
same("asking again before presenting stays in the same round", "error" in again ? again : [again.round, again.roundsLeft, one.ctx.revisionRounds], [1, 1, 1]);
const revision = one.present({ flightId: "f1", hotelId: "hB", relaxedPreference: relaxed }, { flightId: "fN", hotelId: "hA" });
same("presentTrips ends the round and records the trip before and after, from the server's totals", revision && [revision.round, revision.before, revision.after, revision.saves], [
  1,
  { tripId: "t1", flightId: "fN", hotelId: "hA", total: 1666, withinBudget: false, overBy: 516 },
  { tripId: "t1", flightId: "f1", hotelId: "hB", total: 1081, withinBudget: true, overBy: 0 },
  585,
]);
same("the revision says what changed in words and which preference was relaxed", revision && [revision.changes, revision.relaxed], [
  "flight: nonstop → 1 stop (Delta); hotel: Pike Place Inn → Capitol Hill Hostel",
  relaxed,
]);
check("the revision text has no prices", Boolean(revision) && !PRICE_IN_TEXT.test(revision!.changes));
same("the run keeps its revisions and has no round open", [one.ctx.revisions?.length, one.ctx.openRevision], [1, undefined]);
same("presenting again without budgetGap records nothing more", [one.present({ flightId: "f2", hotelId: "hB", relaxedPreference: relaxed }), one.ctx.revisions?.length], [null, 1]);
const fits = await one.gap();
same("budgetGap on a trip that fits starts no round", "error" in fits ? fits : [fits.gap, fits.round, fits.roundsLeft, one.ctx.revisionRounds], [0, null, 1, 1]);
same("a new run starts with no rounds", [newRunContext().revisionRounds ?? 0, newRunContext().revisions ?? []], [0, []]);

// ---- an impossible budget: two rounds, then the third is refused ----
const tight = context(800);
tight.present({ flightId: "fN", hotelId: "hA" });
await tight.gap();
tight.present({ flightId: "f1", hotelId: "hB", relaxedPreference: relaxed });
const second = await tight.gap();
same(`round 2 is the last of ${MAX_REVISION_ROUNDS}`, "error" in second ? second : [second.round, second.roundsLeft], [2, 0]);
tight.present({ flightId: "f2", hotelId: "hB", relaxedPreference: { preference: "nonstop", how: "2 stops on United" } });
const third = await tight.gap();
check(
  "a third round is refused, naming the cheapest package and how far over budget it is",
  "error" in third && /Revision limit reached: this run has used its 2 rounds/.test(third.error) && /f2 \+ hB, relaxing "nonstop" \(total \$931, still over budget by \$131/.test(third.error),
  JSON.stringify(third),
);
same("the refusal starts no round and the run keeps its two revisions", [tight.ctx.revisionRounds, tight.ctx.openRevision, tight.ctx.revisions?.map((r) => [r.round, r.after.flightId, r.after.overBy])], [
  2,
  undefined,
  [
    [1, "f1", 281],
    [2, "f2", 131],
  ],
]);
same("round 2 starts from the trip round 1 ended with", tight.ctx.revisions?.[1].before.flightId, "f1");

// ---- presentTrips' nextStep when nothing fits (Issue 057) ----
const steps = context(1150);
steps.present({ flightId: "fN", hotelId: "hA" });
const firstStep = overBudgetNextStep(steps.ctx, steps.ctx.trips!);
check(
  "nothing fits and no skill loaded: load over-budget-revision and start with budgetGap, round 1 of 2",
  /Load the over-budget-revision skill with loadSkill and follow it, starting with budgetGap \(round 1 of 2\)/.test(firstStep ?? "") &&
    /Never estimate prices or totals yourself/.test(firstStep ?? ""),
  firstStep,
);
steps.ctx.skillsLoaded = ["over-budget-revision"];
check("with the skill loaded it says to follow it", /^No trip is within the budget\. Before answering: Follow the over-budget-revision skill/.test(overBudgetNextStep(steps.ctx, steps.ctx.trips!) ?? ""));
steps.present({ flightId: "f1", hotelId: "hB", relaxedPreference: relaxed }, { flightId: "fN", hotelId: "hA" });
same("no next step once a trip fits", overBudgetNextStep(steps.ctx, steps.ctx.trips!), undefined);
const usedUp = overBudgetNextStep(tight.ctx, tight.ctx.trips!);
check(
  "after both rounds it says to answer now with the server's totals",
  /used its 2 revision rounds\. Answer now/.test(usedUp ?? "") && !PRICE_IN_TEXT.test(usedUp ?? "") && !PRICE_IN_TEXT.test(firstStep ?? ""),
  usedUp,
);

console.log(failures ? `\n${failures} check(s) failed` : "\nAll revision checks passed");
process.exit(failures ? 1 : 0);
