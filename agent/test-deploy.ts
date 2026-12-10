// Run with: npx tsx agent/test-deploy.ts
// Issue 062: what makes the server safe to deploy. No LLM or API calls; runs use a fake LLM and memory storage.
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type OpenAI from "openai";
import { PRIVATE_DATA, SHIPPED_DATA } from "../next.config";
import { LimitConfigError, RUN_ROUTE_MAX_SECONDS, runDeadlineMs, SAVE_MARGIN_SECONDS } from "../mcp-server/lib/limits";
import { projectRoot, rootCandidates } from "../mcp-server/lib/projectRoot";
import { providerFor } from "../mcp-server/lib/providers";
import { forVisitors, looksInternal, PLANNER_UNAVAILABLE, RUN_FAILED, STEP_FAILED } from "../mcp-server/lib/publicText";
import { todayIn, validTimeZone } from "../mcp-server/lib/today";
import { AgentError } from "./llm";
import { publicRun, type SavedRun } from "./runStore";
import { prepareRun, runStream, type RunEvent } from "./runService";

process.env.SMARTTRIP_STORAGE = "memory";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

const env = process.env as Record<string, string | undefined>;
/** Runs fn with these environment variables set (undefined unsets), then puts them back. */
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
}

async function readEvents(stream: ReadableStream<Uint8Array>): Promise<RunEvent[]> {
  const text = await new Response(stream).text();
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as RunEvent);
}

/** A model that records the system prompt of its first call, then fails with this error. */
function spyLlm(fail: Error) {
  const seen: string[] = [];
  const create = async (params: { messages: { role: string; content: unknown }[] }) => {
    seen.push(String(params.messages[0]?.content ?? ""));
    throw fail;
  };
  return { seen, llm: { chat: { completions: { create } } } as unknown as Pick<OpenAI, "chat"> };
}

async function main() {
  // ---- today, in the visitor's time zone (finding #10) ----
  // 05:00 UTC on Dec 11 is 7pm on Dec 10 in Honolulu.
  const moment = new Date("2026-12-11T05:00:00Z");
  check("today in Honolulu is still the day before UTC's", todayIn("Pacific/Honolulu", moment) === "2026-12-10" && todayIn("UTC", moment) === "2026-12-11");
  check("a real time zone is accepted", validTimeZone("America/New_York") === "America/New_York");
  check(
    "junk, overlong and non-string time zones are refused",
    [undefined, "", "Nowhere/Land", "x".repeat(65), 42, { tz: "UTC" }].every((v) => validTimeZone(v) === undefined),
  );
  await withEnv({ SMARTTRIP_TIME_ZONE: "Pacific/Honolulu" }, () => {
    check("with no visitor time zone, SMARTTRIP_TIME_ZONE is used", todayIn(undefined, moment) === "2026-12-10");
    check("a junk visitor time zone falls back to SMARTTRIP_TIME_ZONE", todayIn("Nowhere/Land", moment) === "2026-12-10");
    check("the visitor's time zone wins over SMARTTRIP_TIME_ZONE", todayIn("Asia/Tokyo", moment) === "2026-12-11");
  });
  const serverToday = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(moment);
  const errors: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  await withEnv({ SMARTTRIP_TIME_ZONE: "Mars/Olympus" }, () => {
    check("a bad SMARTTRIP_TIME_ZONE uses the server's own time zone, with a warning", todayIn(undefined, moment) === serverToday && errors.some((e) => /Mars\/Olympus/.test(e)));
  });
  console.error = realError;

  const kept = await prepareRun({ message: "HNL to SEA", timeZone: "Pacific/Honolulu" });
  const dropped = await prepareRun({ message: "HNL to SEA", timeZone: "Nowhere/Land" });
  check("a search keeps the visitor's time zone and quietly drops a junk one", kept.timeZone === "Pacific/Honolulu" && dropped.timeZone === undefined);

  // Kiritimati (UTC+14) and Pago Pago (UTC-11) are 25 hours apart, so their dates always differ.
  const told: Record<string, string> = {};
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    const spy = spyLlm(new AgentError("stop here"));
    await readEvents(runStream(await prepareRun({ message: "HNL to SEA", timeZone: zone }), { llm: spy.llm }));
    told[zone] = /Today is \w+, (\d{4}-\d{2}-\d{2})\./.exec(spy.seen[0] ?? "")?.[1] ?? "";
  }
  check(
    "the model is told today's date in the visitor's time zone",
    told["Pacific/Kiritimati"] === todayIn("Pacific/Kiritimati") && told["Pacific/Pago_Pago"] === todayIn("Pacific/Pago_Pago") && told["Pacific/Kiritimati"] !== told["Pacific/Pago_Pago"],
    JSON.stringify(told),
  );

  // ---- the project folder ----
  const fake = await mkdtemp(path.join(tmpdir(), "smarttrip-root-"));
  await mkdir(path.join(fake, "data"));
  await writeFile(path.join(fake, "data/ideas.json"), "[]");
  await withEnv({ SMARTTRIP_ROOT: fake }, () => {
    check("SMARTTRIP_ROOT is tried first", rootCandidates()[0] === fake && projectRoot() === fake);
  });
  await withEnv({ SMARTTRIP_ROOT: path.join(fake, "missing") }, () => {
    check("a SMARTTRIP_ROOT without data/ideas.json falls through to the next place", existsSync(path.join(projectRoot(), "data/ideas.json")) && projectRoot() !== path.join(fake, "missing"));
  });

  // ---- the run route's time limit ----
  const routeSource = await readFile(path.join(projectRoot(), "app/api/run/route.ts"), "utf8");
  const routeMax = Number(/export const maxDuration = (\d+);/.exec(routeSource)?.[1]);
  check("the run route's maxDuration matches RUN_ROUTE_MAX_SECONDS", routeMax === RUN_ROUTE_MAX_SECONDS, `route says ${routeMax}`);
  check("the default deadline leaves time to save the run", runDeadlineMs() / 1000 + SAVE_MARGIN_SECONDS <= RUN_ROUTE_MAX_SECONDS);
  const most = RUN_ROUTE_MAX_SECONDS - SAVE_MARGIN_SECONDS;
  await withEnv({ AGENT_DEADLINE_SECONDS: String(most) }, () => check(`a ${most}-second deadline is allowed`, runDeadlineMs() === most * 1000));
  await withEnv({ AGENT_DEADLINE_SECONDS: String(most + 1) }, () => {
    let message = "";
    try {
      runDeadlineMs();
    } catch (err) {
      message = err instanceof LimitConfigError ? err.message : `unexpected: ${err}`;
    }
    check("a deadline the host would cut off is a configuration error", /must be at most 150/.test(message), message);
  });

  // ---- data files in the build ----
  const root = projectRoot();
  for (const pattern of SHIPPED_DATA) {
    const rel = pattern.slice(2);
    const exists = rel.endsWith("/**/*") ? readdirSync(path.join(root, rel.slice(0, -5))).length > 0 : existsSync(path.join(root, rel));
    check(`shipped data ${pattern} exists`, exists);
  }
  check(
    "saved runs, cache, counters, eval output and env files are never shipped",
    ["data/runs", "data/cache", "data/counters", "data/eval", ".env"].every((p) => PRIVATE_DATA.some((x) => x.startsWith(`./${p}`))),
  );
  check("no shipped pattern reaches into a private folder", !SHIPPED_DATA.some((s) => PRIVATE_DATA.some((p) => s.startsWith(p.replace("/**/*", "")))));

  // ---- live providers stay off unless set ----
  await withEnv({ FLIGHT_PROVIDER: undefined, HOTEL_PROVIDER: undefined, ACTIVITY_PROVIDER: undefined, DEMO_FALLBACK: undefined }, () => {
    check("with no provider variables, flights, hotels and activities use sample data", (["FLIGHT", "HOTEL", "ACTIVITY"] as const).every((k) => providerFor(k) === "mock"));
  });

  // ---- no raw errors on the deployed site ----
  const internal = [
    "A provider is set to serpapi but SERPAPI_API_KEY is not set. Add it to .env.local, or use the fixture provider.",
    "Can't load the system prompt files (ENOENT: no such file or directory, open '/var/task/mcp-server/prompts/itinerary-format.md').",
    "TypeError: x is undefined\n    at runAgent (/Users/someone/smarttrip/agent/runAgent.ts:120:5)",
    'FLIGHT_PROVIDER="live" is not valid. Use one of: mock, fixture, serpapi.',
  ];
  const plain = [
    "No flights found from HNL to SEA on 2026-12-11.",
    "Unknown flight id HNL-SEA-03: use an id from searchFlights.",
    "Revision limit reached: this run has used its 2 rounds",
  ];
  check("messages naming keys, env files, server paths or stack frames look internal", internal.every(looksInternal), internal.filter((m) => !looksInternal(m)).join(" | "));
  check("ordinary tool errors don't", !plain.some(looksInternal), plain.filter(looksInternal).join(" | "));
  await withEnv({ NODE_ENV: "development" }, () => check("in development, detail is shown as it is", forVisitors(internal[0], "x") === internal[0]));
  await withEnv({ NODE_ENV: "production" }, () =>
    check("in production, internal detail is replaced and plain messages are kept", forVisitors(internal[0], "x") === "x" && forVisitors(plain[0], "x") === plain[0]),
  );

  const saved: SavedRun = {
    runId: "00000000-0000-4000-8000-000000000062",
    createdAt: new Date().toISOString(),
    status: "error",
    message: "HNL to SEA",
    request: null,
    trips: null,
    answer: null,
    trace: [
      { step: 1, name: "searchFlights", args: "{}", isError: true, result: internal[0], ms: 3 },
      { step: 1, name: "searchHotels", args: "{}", isError: true, result: plain[0], ms: 3 },
      { step: 2, name: "lookupAirport", args: "{}", isError: false, result: '{"note":"FAKE_LOOKING_NAME is fine in a result"}', ms: 3 },
    ],
    usage: { llmCalls: 0, promptTokens: 0, completionTokens: 0 },
    messages: [],
    results: [],
    error: "401: OPENROUTER_API_KEY is wrong, expired, or was regenerated.",
  };
  await withEnv({ NODE_ENV: "production" }, () => {
    const shown = publicRun(saved);
    check(
      "in production a saved run shows plain messages for internal failures",
      shown.trace[0].result === STEP_FAILED && shown.trace[1].result === plain[0] && shown.trace[2].result === saved.trace[2].result && shown.error === RUN_FAILED,
      JSON.stringify(shown.trace.map((t) => t.result)),
    );
  });
  await withEnv({ NODE_ENV: "development" }, () => {
    const shown = publicRun(saved);
    check("in development a saved run shows the detail", shown.trace[0].result === internal[0] && shown.error === saved.error);
  });

  const noKey = new AgentError("No API key. Add OPENROUTER_API_KEY (or LLM_API_KEY for the course gateway) to .env.local.");
  const logged: string[] = [];
  console.error = (...args: unknown[]) => logged.push(args.join(" "));
  const prodEvents = await withEnv({ NODE_ENV: "production" }, async () => readEvents(runStream(await prepareRun({ message: "HNL to SEA" }), { llm: spyLlm(noKey).llm })));
  console.error = realError;
  const prodError = prodEvents.find((e) => e.type === "error");
  check(
    "in production a model failure tells the visitor the planner is unavailable, and logs the detail",
    prodError?.type === "error" && prodError.message === PLANNER_UNAVAILABLE && logged.some((l) => l.includes("OPENROUTER_API_KEY")),
    JSON.stringify(prodError),
  );
  const devEvents = await withEnv({ NODE_ENV: "development" }, async () => readEvents(runStream(await prepareRun({ message: "HNL to SEA" }), { llm: spyLlm(noKey).llm })));
  const devError = devEvents.find((e) => e.type === "error");
  check("in development the same failure shows how to fix it", devError?.type === "error" && devError.message === noKey.message);

  console.log(failures === 0 ? "\nAll deploy checks passed." : `\n${failures} deploy check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
