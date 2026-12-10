// Usage: npm run eval -- --label before [--only <case id>] [--yes]
// Runs the evaluation set (data/eval/cases.json) through the real model and grades each case with structured checks
// (scripts/eval-checks.ts). Spends LLM tokens, so it prints the expected cost and asks before starting. Flights and
// hotels always come from the sample data, so it never spends a SerpApi search. Not part of `npm run check`.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { config } from "dotenv";
import OpenAI from "openai";
import { describeLlmError, llmProvider } from "../agent/llm";
import { runAgent, type AgentResult } from "../agent/runAgent";
import { projectRoot } from "../mcp-server/lib/projectRoot";
import { grade, type CheckResult, type EvalCase } from "./eval-checks";

const root = projectRoot();
export const CASES_FILE = path.join(root, "data/eval/cases.json");
const SUMMARY_DIR = path.join(root, "data/eval");
const RESULTS_DIR = path.join(root, "data/eval/results");
const DOC_FILE = path.join(root, "docs/eval-results.md");

/** "Today" for every eval run, so dates like "mid-January" resolve the same way before and after a change. */
export const EVAL_TODAY = "2026-12-01";
// Measured on the 20 real runs saved in data/runs/ (2026-12-01): median and largest prompt tokens per run, median
// completion tokens. Used only for the estimate printed before the run.
const MEDIAN_PROMPT_TOKENS = 26_500;
const MAX_PROMPT_TOKENS = 65_000;
const MEDIAN_COMPLETION_TOKENS = 900;

type Usage = AgentResult["usage"];
export type CaseOutcome = {
  id: string;
  title: string;
  /** The status of each turn, e.g. ["needs_input", "done"]. */
  statuses: string[];
  checks: CheckResult[];
  passed: number;
  usage: Usage;
  seconds: number;
  error?: string;
};
export type EvalSummary = {
  label: string;
  date: string;
  model: string;
  provider: string;
  today: string;
  cases: CaseOutcome[];
  /** Written by hand in the summary file: what this run was, shown under its heading. Kept when the label is re-run. */
  note?: string;
};

/**
 * Sample flights and hotels, saved activity searches (there are no sample activities), and saved weather, with no
 * SerpApi key: whatever .env.local says, nothing live is called.
 */
export function forceOfflineData() {
  process.env.FLIGHT_PROVIDER = "mock";
  process.env.HOTEL_PROVIDER = "mock";
  process.env.ACTIVITY_PROVIDER = "fixture";
  process.env.SMARTTRIP_WEATHER = "fixture";
  delete process.env.SERPAPI_API_KEY;
  delete process.env.DEMO_FALLBACK;
}

export async function loadCases(file = CASES_FILE): Promise<EvalCase[]> {
  return JSON.parse(await readFile(file, "utf8")) as EvalCase[];
}

const runsIn = (cases: EvalCase[]) => cases.reduce((n, c) => n + (c.answer ? 2 : 1), 0);
const thousands = (n: number) => `${Math.round(n / 1000)}k`;

/** What the run will cost, printed before asking to go ahead. */
export function costSummary(cases: EvalCase[], model: string, provider: string): string {
  const runs = runsIn(cases);
  return [
    `Evaluation: ${cases.length} case(s), ${runs} agent run(s) (a case with a follow-up answer runs twice).`,
    `Model: ${model} via ${provider}.`,
    "Data: sample flights and hotels, saved activity searches and weather. SerpApi searches: 0.",
    `Estimated tokens: about ${thousands(runs * MEDIAN_PROMPT_TOKENS)} prompt + ${thousands(runs * MEDIAN_COMPLETION_TOKENS)} completion ` +
      `(median saved run); up to about ${thousands(runs * MAX_PROMPT_TOKENS)} prompt if every run is as long as the longest.`,
  ].join("\n");
}

/** A failure that should stop the whole evaluation, such as a used-up course budget. */
class StopEval extends Error {}

const addUsage = (a: Usage, b: Usage): Usage => ({
  llmCalls: a.llmCalls + b.llmCalls,
  promptTokens: a.promptTokens + b.promptTokens,
  completionTokens: a.completionTokens + b.completionTokens,
});

/** Runs one case (and its follow-up answer, if the agent asks) and grades it. */
export async function runCase(c: EvalCase, llm?: Pick<OpenAI, "chat">): Promise<{ outcome: CaseOutcome; turns: AgentResult[] }> {
  const started = Date.now();
  const turns: AgentResult[] = [];
  let error: string | undefined;
  try {
    let result = await runAgent([{ role: "user", content: c.message }], undefined, { llm, today: EVAL_TODAY });
    turns.push(result);
    if (c.answer && result.status === "needs_input") {
      result = await runAgent([...result.messages, { role: "user", content: c.answer }], undefined, {
        llm,
        today: EVAL_TODAY,
        priorResults: result.results,
      });
      turns.push(result);
    }
  } catch (err) {
    // An unreachable gateway (no VPN, a timeout), a used-up budget, or a bad key would fail every case the same way.
    if (
      err instanceof OpenAI.APIConnectionError ||
      (err instanceof OpenAI.APIError && (err.status === 429 || err.status === 402 || err.status === 401))
    ) {
      throw new StopEval(describeLlmError(err, llmProvider()) ?? err.message);
    }
    error = describeLlmError(err, llmProvider()) ?? (err instanceof Error ? err.message : String(err));
  }
  const checks = c.checks.map((check) => grade(check, turns));
  const usage = turns.reduce((u, t) => addUsage(u, t.usage), { llmCalls: 0, promptTokens: 0, completionTokens: 0 });
  return {
    outcome: {
      id: c.id,
      title: c.title,
      statuses: turns.map((t) => t.status),
      checks,
      passed: checks.filter((r) => r.pass).length,
      usage,
      seconds: Math.round((Date.now() - started) / 1000),
      ...(error ? { error } : {}),
    },
    turns,
  };
}

export type EvalOptions = {
  label: string;
  cases: EvalCase[];
  /** Asked with the cost summary; nothing runs unless it resolves true. */
  confirm: (summary: string) => Promise<boolean>;
  log?: (line: string) => void;
  /** A scripted LLM for tests; the real one otherwise. */
  llm?: Pick<OpenAI, "chat">;
  summaryDir?: string;
  resultsDir?: string;
  docFile?: string;
};

/** Runs the cases, saves the raw runs and a summary, and rewrites the results document. Null, with nothing saved, if not confirmed or if no case reached the model. */
export async function runEval(opts: EvalOptions): Promise<EvalSummary | null> {
  const { label, cases, confirm, log = console.log, llm } = opts;
  const summaryDir = opts.summaryDir ?? SUMMARY_DIR;
  const resultsDir = opts.resultsDir ?? RESULTS_DIR;
  const docFile = opts.docFile ?? DOC_FILE;
  const provider = llmProvider();
  if (!llm && !provider.apiKey) {
    throw new Error(`No API key: set ${provider.keyVar} in .env.local.`);
  }
  if (!(await confirm(costSummary(cases, provider.model, provider.name)))) return null;

  forceOfflineData();
  const outcomes: CaseOutcome[] = [];
  await mkdir(path.join(resultsDir, label), { recursive: true });
  for (const c of cases) {
    log(`- ${c.id}: ${c.title}`);
    try {
      const { outcome, turns } = await runCase(c, llm);
      // A case that never reached the model measured nothing; counting it would record a fake failure.
      if (outcome.usage.llmCalls === 0) {
        log(`  not counted, the model was never called${outcome.error ? `: ${outcome.error}` : ""}`);
        continue;
      }
      outcomes.push(outcome);
      await writeFile(path.join(resultsDir, label, `${c.id}.json`), JSON.stringify({ outcome, turns }, null, 2));
      log(`  ${outcome.passed}/${outcome.checks.length} checks, ${outcome.usage.llmCalls} LLM calls, ${thousands(outcome.usage.promptTokens)} prompt tokens, ${outcome.seconds}s${outcome.error ? `, error: ${outcome.error}` : ""}`);
    } catch (err) {
      if (!(err instanceof StopEval)) throw err;
      log(`  stopped: ${err.message}`);
      break;
    }
  }

  if (outcomes.length === 0) {
    log("No case reached the model, so nothing was saved.");
    return null;
  }

  // A partial run (--only) replaces just its cases in the saved summary for this label.
  const summaryFile = path.join(summaryDir, `summary-${label}.json`);
  const previous = await readFile(summaryFile, "utf8").then((t) => JSON.parse(t) as EvalSummary).catch(() => null);
  const ran = new Set(outcomes.map((o) => o.id));
  const allIds = (await loadCases().catch(() => cases)).map((c) => c.id);
  const merged = [...(previous?.cases ?? []).filter((o) => !ran.has(o.id)), ...outcomes].sort(
    (a, b) => allIds.indexOf(a.id) - allIds.indexOf(b.id),
  );
  const summary: EvalSummary = {
    label,
    date: new Date().toISOString().slice(0, 10),
    model: provider.model,
    provider: provider.name,
    today: EVAL_TODAY,
    cases: merged,
    ...(previous?.note ? { note: previous.note } : {}),
  };
  await mkdir(summaryDir, { recursive: true });
  await writeFile(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(docFile, renderDoc(await loadSummaries(summaryDir)));
  return summary;
}

export async function loadSummaries(dir: string): Promise<EvalSummary[]> {
  const files = (await readdir(dir)).filter((f) => /^summary-.+\.json$/.test(f));
  const all = await Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(dir, f), "utf8")) as EvalSummary));
  // "before" first, then the rest by date.
  return all.sort((a, b) => (a.label === "before" ? -1 : b.label === "before" ? 1 : a.date.localeCompare(b.date)));
}

const totalChecks = (s: EvalSummary) => s.cases.reduce((n, c) => n + c.checks.length, 0);
const passedChecks = (s: EvalSummary) => s.cases.reduce((n, c) => n + c.passed, 0);
const casesPassed = (s: EvalSummary) => s.cases.filter((c) => c.passed === c.checks.length).length;
const sum = (s: EvalSummary, k: keyof Usage) => s.cases.reduce((n, c) => n + c.usage[k], 0);

/** docs/eval-results.md: every saved label, and a before/after table once both exist. Built only from the summaries. */
export function renderDoc(summaries: EvalSummary[]): string {
  const out = [
    "# SmartTrip: evaluation results",
    "",
    "Generated by `npm run eval -- --label <label>` from `data/eval/cases.json`. Each case runs through the real model with",
    "sample flights and hotels and saved activity searches (no SerpApi searches), and is graded by checks on the saved run's fields: status, the",
    "recorded request, the presented trips, and the tool trace. The agent's prose is never graded. One run per case, so a",
    "single case can pass or fail by chance.",
    "",
  ];
  const before = summaries.find((s) => s.label === "before");
  const after = summaries.find((s) => s.label === "after");
  if (before && after) {
    // Later issues added checks the "before" run never had, so "after" is also scored on the checks both runs share.
    const shared = (c: CaseOutcome) => {
      const names = new Set(before.cases.find((b) => b.id === c.id)?.checks.map((r) => r.name) ?? []);
      const checks = c.checks.filter((r) => names.has(r.name));
      return { passed: checks.filter((r) => r.pass).length, total: checks.length };
    };
    out.push(
      "## Before and after",
      "",
      "\"Same checks\" scores the after run only on the checks the before run had; \"All checks\" adds the ones later issues",
      "added (each marked with the issue it needs in the tables below).",
      "",
      "| Case | Before | After, same checks | After, all checks |",
      "|---|---|---|---|",
    );
    let sharedPassed = 0;
    let sharedTotal = 0;
    for (const c of before.cases) {
      const a = after.cases.find((x) => x.id === c.id);
      const same = a ? shared(a) : null;
      if (same) {
        sharedPassed += same.passed;
        sharedTotal += same.total;
      }
      out.push(
        `| ${c.title} | ${c.passed}/${c.checks.length} | ${same ? `${same.passed}/${same.total}` : "not run"} | ` +
          `${a ? `${a.passed}/${a.checks.length}` : "not run"} |`,
      );
    }
    out.push(
      `| **All cases** | **${casesPassed(before)}/${before.cases.length} cases, ${passedChecks(before)}/${totalChecks(before)} checks** | ` +
        `**${sharedPassed}/${sharedTotal} checks** | ` +
        `**${casesPassed(after)}/${after.cases.length} cases, ${passedChecks(after)}/${totalChecks(after)} checks** |`,
      "",
    );
  }
  for (const s of summaries) {
    out.push(
      `## ${s.label}`,
      "",
      `${s.date}, ${s.model} via ${s.provider}, "today" fixed to ${s.today}. ` +
        `${casesPassed(s)} of ${s.cases.length} cases fully passed, ${passedChecks(s)} of ${totalChecks(s)} checks. ` +
        `${sum(s, "llmCalls")} LLM calls, ${sum(s, "promptTokens").toLocaleString("en-US")} prompt and ` +
        `${sum(s, "completionTokens").toLocaleString("en-US")} completion tokens.`,
      "",
      ...(s.note ? [s.note, ""] : []),
      "| Case | Checks | Status | LLM calls | Prompt tokens | Seconds | Failed checks |",
      "|---|---|---|---|---|---|---|",
    );
    for (const c of s.cases) {
      const failed = c.checks
        .filter((r) => !r.pass)
        .map((r) => `${r.name}${r.needs ? ` (needs ${r.needs})` : ""}: ${r.detail.replace(/\|/g, "/")}`);
      if (c.error) failed.unshift(`error: ${c.error}`);
      out.push(
        `| ${c.title} | ${c.passed}/${c.checks.length} | ${c.statuses.join(", ") || "none"} | ${c.usage.llmCalls} | ` +
          `${c.usage.promptTokens.toLocaleString("en-US")} | ${c.seconds} | ${failed.join("<br>") || ""} |`,
      );
    }
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  config({ path: [path.join(root, ".env.local"), path.join(root, ".env")], quiet: true });
  const label = argValue("--label") ?? "before";
  if (!/^[a-z0-9-]+$/.test(label)) throw new Error("--label must be lowercase letters, digits, or dashes.");
  const only = argValue("--only");
  const all = await loadCases();
  const cases = only ? all.filter((c) => c.id === only) : all;
  if (cases.length === 0) throw new Error(`No case "${only}". Cases: ${all.map((c) => c.id).join(", ")}.`);

  const confirm = async (summary: string) => {
    console.log(summary);
    if (process.argv.includes("--yes")) return true;
    if (!process.stdin.isTTY) {
      console.log("Not a terminal: run again with --yes to go ahead.");
      return false;
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question("Go ahead? [y/N] ")).trim().toLowerCase();
    rl.close();
    return answer === "y" || answer === "yes";
  };
  const summary = await runEval({ label, cases, confirm });
  if (!summary) {
    console.log("Nothing was saved.");
    return;
  }
  console.log(
    `\n${label}: ${casesPassed(summary)}/${summary.cases.length} cases fully passed, ${passedChecks(summary)}/${totalChecks(summary)} checks; ` +
      `${sum(summary, "llmCalls")} LLM calls, ${sum(summary, "promptTokens").toLocaleString("en-US")} prompt + ` +
      `${sum(summary, "completionTokens").toLocaleString("en-US")} completion tokens. Written to docs/eval-results.md.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
