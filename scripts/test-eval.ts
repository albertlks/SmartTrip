// Run with: npx tsx scripts/test-eval.ts
// No LLM or API calls: the evaluation runner and its checks are driven by a scripted fake LLM on sample data, and
// everything is written to temporary folders.
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import OpenAI from "openai";
import { fakeLlm, type FakeTurn } from "../agent/fakeLlm";
import { loadCases, renderDoc, runEval, forceOfflineData, type EvalSummary } from "./eval";
import { grade, type EvalCase } from "./eval-checks";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

const request = (r: Record<string, unknown>) => ({
  origin: "Honolulu",
  destinationsFromIdeas: false,
  travelersDefaulted: false,
  preferences: [],
  question: null,
  ...r,
});

/** A scripted run: record the request, search one route, present the given packages, finish. */
type Package = { flightId: string; hotelId: string; relaxedPreference?: { preference: string; how: string } };
const plan = (req: Record<string, unknown>, dest: string, dates: [string, string], packages: Package[]): FakeTurn[] => [
  { calls: [{ name: "recordRequest", args: request(req) }] },
  {
    calls: [
      { name: "searchFlights", args: { origin: "HNL", destination: dest, departDate: dates[0], returnDate: dates[1] } },
      { name: "searchHotels", args: { destination: dest, checkIn: dates[0], checkOut: dates[1], travelers: req.travelers } },
    ],
  },
  {
    calls: [
      {
        name: "presentTrips",
        args: { budget: req.budget, travelers: req.travelers, trips: packages.map((p) => ({ ...p, reason: "Scripted." })) },
      },
    ],
  },
  { text: "Done." },
];

async function dirs() {
  const base = await mkdtemp(path.join(tmpdir(), "smarttrip-eval-"));
  return { summaryDir: base, resultsDir: path.join(base, "results"), docFile: path.join(base, "eval-results.md") };
}

async function main() {
  const cases = await loadCases();
  const byId = (id: string) => cases.find((c) => c.id === id)!;
  const quiet = () => {};

  // ---- the case file ----
  check(`the evaluation set has 8 to 10 cases (${cases.length})`, cases.length >= 8 && cases.length <= 10);
  check("case ids are unique", new Set(cases.map((c) => c.id)).size === cases.length);
  check("every case has at least one check", cases.every((c) => c.checks.length > 0));

  // ---- nothing runs without confirmation ----
  const refused = await dirs();
  let llmCalls = 0;
  const counting = {
    chat: { completions: { create: async () => { llmCalls++; throw new Error("must not be called"); } } },
  } as unknown as Pick<OpenAI, "chat">;
  let shown = "";
  const declined = await runEval({ label: "t", cases, llm: counting, log: quiet, ...refused, confirm: async (s) => ((shown = s), false) });
  check("declining makes no LLM call and writes nothing", declined === null && llmCalls === 0 && (await readdir(refused.summaryDir)).length === 0);
  check(
    "the cost summary names the runs, the model, and 0 SerpApi searches",
    /10 case\(s\), 11 agent run\(s\)/.test(shown) && /Model: /.test(shown) && /SerpApi searches: 0/.test(shown) && /Estimated tokens: about 292k prompt/.test(shown),
    shown,
  );

  // ---- live providers are switched off ----
  process.env.FLIGHT_PROVIDER = "serpapi";
  process.env.SERPAPI_API_KEY = "test";
  forceOfflineData();
  check(
    "eval runs use sample flights and hotels, saved activity searches, and no SerpApi key, whatever .env.local says",
    process.env.FLIGHT_PROVIDER === "mock" && process.env.HOTEL_PROVIDER === "mock" && process.env.ACTIVITY_PROVIDER === "fixture" && !process.env.SERPAPI_API_KEY,
  );

  // ---- grading: a good run passes, a bad one fails the right check ----
  const good = await dirs();
  const basic = await runEval({
    label: "before",
    cases: [byId("basic")],
    // Mock ids: f003 is a $385 1-stop flight, h002 the $135/night Pike Place Inn.
    llm: fakeLlm(plan({ destinations: ["Seattle"], departDate: "2026-12-11", returnDate: "2026-12-15", travelers: 2, budget: 2000 }, "SEA", ["2026-12-11", "2026-12-15"], [{ flightId: "f003", hotelId: "h002" }])),
    log: quiet,
    confirm: async () => true,
    ...good,
  });
  const basicCase = basic?.cases[0];
  check("a run that does everything right passes every check", basicCase?.passed === basicCase?.checks.length, JSON.stringify(basicCase?.checks.filter((c) => !c.pass)));

  const bad = await runEval({
    label: "before",
    cases: [byId("relax-one-step")],
    // f007 is the $310 2-stop flight: within budget, but it relaxes "nonstop" further than needed.
    llm: fakeLlm(plan({ destinations: ["Seattle"], departDate: "2026-12-11", returnDate: "2026-12-15", travelers: 2, budget: 1150, preferences: ["nonstop"] }, "SEA", ["2026-12-11", "2026-12-15"], [{ flightId: "f007", hotelId: "h003", relaxedPreference: { preference: "nonstop", how: "2 stops" } }])),
    log: quiet,
    confirm: async () => true,
    ...good,
  });
  const failed = bad?.cases.find((c) => c.id === "relax-one-step")?.checks.filter((c) => !c.pass).map((c) => c.name);
  check("relaxing nonstop to 2 stops fails only the 1-stop check", JSON.stringify(failed) === JSON.stringify(["best match has 1 stop"]), JSON.stringify(failed));
  check("a second run for the same label keeps the first case in the summary", bad?.cases.map((c) => c.id).join() === "basic,relax-one-step", bad?.cases.map((c) => c.id).join());

  // A case with a follow-up: the agent asks for the budget, then plans with the answer.
  const asks: FakeTurn[] = [
    { calls: [{ name: "recordRequest", args: request({ destinations: ["Portland, Oregon"], departDate: "2026-12-11", returnDate: "2026-12-14", travelers: 1, budget: null, question: "What's your total budget?" }) }] },
    { text: "What's your total budget?" },
    ...plan({ destinations: ["Portland, Oregon"], departDate: "2026-12-11", returnDate: "2026-12-14", travelers: 1, budget: 900 }, "PDX", ["2026-12-11", "2026-12-14"], [{ flightId: "f009", hotelId: "h010" }]),
  ];
  const twoTurns = await runEval({ label: "two", cases: [byId("missing-budget")], llm: fakeLlm(asks), log: quiet, confirm: async () => true, ...good });
  const missing = twoTurns?.cases[0];
  check(
    "a question, then the answer: both turns are graded",
    missing?.statuses.join() === "needs_input,done" && missing.passed === missing.checks.length,
    JSON.stringify(missing?.checks.filter((c) => !c.pass)),
  );

  // A tool that doesn't exist yet fails its check, marked with the issue it needs.
  const sights = byId("see-the-sights").checks.find((c) => c.check === "toolCalled");
  check("the activities check says which issue it needs", sights?.needs === "Issue 045");
  // A run saved before Issue 048 has no relaxedPreference on its trips: the check fails readably instead of throwing.
  const oldTrip = { withinBudget: true, totals: { total: 1, budget: 2 }, flight: { stops: 1 } };
  const oldRun = { status: "done", trips: [oldTrip], trace: [] } as unknown as Parameters<typeof grade>[1][number];
  const relaxedCheck = grade({ check: "bestMatchRelaxed", preference: "nonstop", needs: "Issue 048" }, [oldRun]);
  check(
    "the relaxed-preference check reads older runs as nothing recorded",
    !relaxedCheck.pass && relaxedCheck.detail === "nothing recorded" && relaxedCheck.needs === "Issue 048",
    JSON.stringify(relaxedCheck),
  );

  const roundsCheck = grade({ check: "revisionRounds", min: 1, max: 2, needs: "Issue 053" }, [oldRun]);
  check(
    "the revision-rounds check reads older runs as no revisions",
    !roundsCheck.pass && roundsCheck.detail === "no revisions" && roundsCheck.name === "1 to 2 revision rounds recorded",
    JSON.stringify(roundsCheck),
  );
  const dayCheck = grade({ check: "bestMatchDayPlan", maxPerDay: 3, needs: "Issue 055" }, [oldRun]);
  check("the day-plan check reads older runs as no day plan", !dayCheck.pass && dayCheck.detail === "no day plan", JSON.stringify(dayCheck));
  const planRun = (counts: number[]) =>
    ({ ...oldRun, trips: [{ ...oldTrip, dayPlan: counts.map((n, i) => ({ date: `2026-12-1${i}`, activityIds: Array(n).fill("a") })) }] }) as typeof oldRun;
  const [paced, crowded] = [planRun([1, 3, 2]), planRun([2, 4])].map((r) => grade({ check: "bestMatchDayPlan", maxPerDay: 3 }, [r]));
  check("a paced plan passes and a crowded day fails", paced.pass && paced.detail === "3 days: 1, 3, 2 places" && !crowded.pass, JSON.stringify([paced, crowded]));
  const rated = (rating: number | undefined) =>
    grade({ check: "bestMatchHotelRating", min: 4 }, [{ ...oldRun, trips: [{ ...oldTrip, hotel: { ...oldTrip.hotel, name: "Inn", rating } }] } as typeof oldRun]);
  const [good4, low, unrated] = [rated(4.2), rated(3.6), rated(undefined)];
  check(
    "the hotel-rating check passes 4.2, fails 3.6 and an unrated hotel",
    good4.pass && good4.detail === "4.2 (Inn)" && !low.pass && !unrated.pass && unrated.detail === "unrated (Inn)" && good4.name === "best match hotel rated at least 4",
    JSON.stringify([good4, low, unrated]),
  );
  const side = (flightId: string) => ({ tripId: "t1", flightId, hotelId: "h1", total: 1, withinBudget: false, overBy: 1 });
  const revisedRun = { ...oldRun, revisions: [{ round: 1, before: side("f1"), after: side("f2"), saves: 0, changes: "" }] } as typeof oldRun;
  const oneRound = grade({ check: "revisionRounds", min: 1, max: 2 }, [revisedRun]);
  check("a run with one revision passes it and says what changed", oneRound.pass && oneRound.detail === "f1+h1 → f2+h1", JSON.stringify(oneRound));

  // ---- outputs ----
  const raw = await readdir(path.join(good.resultsDir, "before"));
  check("each case's runs are saved for inspection", raw.includes("basic.json") && raw.includes("relax-one-step.json"), raw.join(", "));
  const doc = await readFile(good.docFile, "utf8");
  check("the results document lists each case with its checks", doc.includes("| Simple trip that fits | 7/7 |") && doc.includes("best match has 1 stop: 2 stops"), doc);

  const summary = (label: string, passed: number): EvalSummary => ({
    label,
    date: "2026-12-01",
    model: "m",
    provider: "p",
    today: "2026-12-01",
    cases: [{ id: "basic", title: "Simple trip", statuses: ["done"], checks: [{ name: "a", pass: passed > 0, detail: "" }], passed, usage: { llmCalls: 1, promptTokens: 10, completionTokens: 1 }, seconds: 1 }],
  });
  const compared = renderDoc([summary("before", 0), summary("after", 1)]);
  check("with before and after, the document starts with a comparison", compared.includes("## Before and after") && compared.includes("| Simple trip | 0/1 | 1/1 | 1/1 |"), compared);
  // A check added after the before run counts only under "all checks".
  const later = summary("after", 1);
  later.cases[0].checks.push({ name: "b", pass: false, detail: "", needs: "Issue 056" });
  later.note = "Rerun after the fix.";
  const widened = renderDoc([summary("before", 0), later]);
  check(
    "the comparison scores the after run on the before run's checks too, and shows a label's note",
    widened.includes("| Simple trip | 0/1 | 1/1 | 1/2 |") && widened.includes("**1/1 checks**") && widened.includes("\nRerun after the fix.\n"),
    widened,
  );

  const unused: EvalCase[] = [];
  const empty = await dirs();
  check(
    "an empty case list costs nothing and saves nothing",
    (await runEval({ label: "e", cases: unused, llm: counting, log: quiet, confirm: async () => true, ...empty })) === null &&
      llmCalls === 0 &&
      !(await readdir(empty.summaryDir)).some((f) => f.startsWith("summary-") || f.endsWith(".md")),
  );

  // ---- an unreachable gateway stops the run, and a run that never reached the model saves nothing ----
  let attempts = 0;
  const unreachable = {
    chat: {
      completions: {
        create: async () => {
          attempts++;
          throw new OpenAI.APIConnectionTimeoutError();
        },
      },
    },
  } as unknown as Pick<OpenAI, "chat">;
  const offline = await dirs();
  const lines: string[] = [];
  const stopped = await runEval({ label: "before", cases, llm: unreachable, log: (l) => lines.push(l), confirm: async () => true, ...offline });
  check("an unreachable gateway stops after the first case", stopped === null && attempts === 1, `${attempts} attempts`);
  check(
    "and nothing is saved: no summary, no results document",
    !(await readdir(offline.summaryDir)).some((f) => f.startsWith("summary-") || f.endsWith(".md")),
  );
  check("the log says why it stopped and that nothing was saved", lines.some((l) => /stopped: Can't reach/.test(l)) && lines.at(-1) === "No case reached the model, so nothing was saved.", lines.join(" | "));

  const failing = {
    chat: { completions: { create: async () => { throw new Error("unexpected"); } } },
  } as unknown as Pick<OpenAI, "chat">;
  const brokenDirs = await dirs();
  check(
    "a case whose model call failed some other way isn't counted as a failure",
    (await runEval({ label: "x", cases: [byId("basic")], llm: failing, log: quiet, confirm: async () => true, ...brokenDirs })) === null,
  );
  check("a check with no run says so", grade({ check: "bestMatchFits" }, []).detail === "no run");

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll evaluation checks passed");
  process.exit(failures ? 1 : 0);
}

main();
