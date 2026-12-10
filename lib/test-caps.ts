// Run with: npx tsx lib/test-caps.ts
// No LLM or API calls: the site-wide caps on searches (Issue 061), on a fixed clock and temporary counters. The run
// route is called as a function only with its caps already full, so it refuses before any model call; the one run
// that does go through uses a scripted model on sample data.
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type OpenAI from "openai";
import { fakeLlm, type FakeTurn } from "../agent/fakeLlm";
import { recordRunTokens, reserveRun, todaysUsage } from "../agent/runCaps";
import { prepareRun, runStream } from "../agent/runService";
import { POST as runPost } from "../app/api/run/route";

process.env.SMARTTRIP_WEATHER = "fixture";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

const CAP_VARS = ["CAP_RUNS_PER_IP_HOUR", "CAP_RUNS_PER_SESSION_DAY", "CAP_RUNS_PER_DAY", "CAP_TOKENS_PER_DAY"] as const;
function caps(values: Partial<Record<(typeof CAP_VARS)[number], number>>) {
  for (const k of CAP_VARS) {
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = String(values[k]);
  }
}
const freshCounters = async () => {
  process.env.SMARTTRIP_COUNTERS_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-caps-"));
  return process.env.SMARTTRIP_COUNTERS_DIR;
};

const T = Date.UTC(2026, 11, 10, 21, 45); // 21:45 UTC: 15 minutes to the next hour
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const outcomes = async (n: number, args: Parameters<typeof reserveRun>[0]) => {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await reserveRun(args);
    out.push(r.ok ? "ok" : r.cap);
  }
  return out.join(",");
};

const post = (body: unknown, ip: string) =>
  new Request("http://localhost/api/run", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify(body),
  });

async function main() {
  // ---- per address, per hour ----
  const dir = await freshCounters();
  caps({ CAP_RUNS_PER_IP_HOUR: 2 });
  check("an address gets 2 searches an hour, then the IP cap", (await outcomes(3, { ip: "1.1.1.1", now: T })) === "ok,ok,ip");
  const ipRefusal = await reserveRun({ ip: "1.1.1.1", now: T });
  check("the IP refusal says when to try again", !ipRefusal.ok && /Demo limit reached: at most 2 searches an hour from one connection.*Try again in 15 minutes\./.test(ipRefusal.message), JSON.stringify(ipRefusal));
  check("another address is unaffected", (await reserveRun({ ip: "2.2.2.2", now: T })).ok);
  check("the next hour starts over", (await reserveRun({ ip: "1.1.1.1", now: T + HOUR })).ok);
  const stored = (await Promise.all((await readdir(dir)).map((f) => readFile(path.join(dir, f), "utf8")))).join(" ") + (await readdir(dir)).join(" ");
  check("addresses are stored only as hashes", !stored.includes("1.1.1.1") && !stored.includes("2.2.2.2"));

  // ---- per session, per day ----
  await freshCounters();
  caps({ CAP_RUNS_PER_SESSION_DAY: 2 });
  const sid = "8d2f6c1e-0000-4000-8000-000000000001";
  const bySession = [];
  for (const ip of ["3.3.3.1", "3.3.3.2", "3.3.3.3"]) bySession.push(await reserveRun({ ip, sessionId: sid, now: T }));
  const sessionRefusal = bySession[2];
  check(
    "a session gets 2 searches a day across addresses, then the session cap",
    bySession[0].ok && bySession[1].ok && !sessionRefusal.ok && sessionRefusal.cap === "session" && /this access code has run its 2 searches for today/.test(sessionRefusal.message),
    JSON.stringify(bySession),
  );
  check("without a session (no code needed) the session cap doesn't apply", (await outcomes(3, { ip: "3.3.3.9", now: T })) === "ok,ok,ok");
  check("the next day the session starts over", (await reserveRun({ ip: "3.3.3.4", sessionId: sid, now: T + DAY })).ok);

  // ---- the site, per day ----
  await freshCounters();
  caps({ CAP_RUNS_PER_DAY: 3 });
  const site: string[] = [];
  for (const ip of ["4.0.0.1", "4.0.0.2", "4.0.0.3", "4.0.0.4"]) {
    const r = await reserveRun({ ip, now: T });
    site.push(r.ok ? "ok" : `${r.cap}: ${r.message}`);
  }
  check("the site gets 3 searches a day from anyone, then the site cap", site.slice(0, 3).join() === "ok,ok,ok" && /^site: Demo limit reached: this site has run its 3 searches for today\. Saved searches are still open\./.test(site[3]), site.join(" | "));
  check("the next day the site starts over", (await reserveRun({ ip: "4.0.0.5", now: T + DAY })).ok);

  // The narrowest cap is reserved first, so one busy address can't use up the site's searches.
  await freshCounters();
  caps({ CAP_RUNS_PER_IP_HOUR: 1, CAP_RUNS_PER_DAY: 5 });
  await outcomes(10, { ip: "5.5.5.5", now: T });
  check("10 tries from one address over its cap use 1 of the site's searches", (await todaysUsage(T)).runs === 1, JSON.stringify(await todaysUsage(T)));

  // Parallel requests can't slip past a cap: each reserves before it compares.
  await freshCounters();
  caps({ CAP_RUNS_PER_DAY: 5 });
  const racing = await Promise.all(Array.from({ length: 20 }, (_, i) => reserveRun({ ip: `6.0.0.${i}`, now: T })));
  check("20 searches at once with a site cap of 5: exactly 5 go ahead", racing.filter((r) => r.ok).length === 5, String(racing.filter((r) => r.ok).length));

  // ---- the day's tokens ----
  await freshCounters();
  caps({ CAP_TOKENS_PER_DAY: 100_000 });
  await recordRunTokens(60_000, T);
  check("under the token budget, searches go ahead", (await reserveRun({ ip: "7.7.7.7", now: T })).ok);
  await recordRunTokens(45_000.4, T);
  await recordRunTokens(0, T);
  const tokenRefusal = await reserveRun({ ip: "7.7.7.8", now: T });
  check(
    "once the day's tokens reach the budget, searches are refused, and the refusal reserves nothing",
    !tokenRefusal.ok && tokenRefusal.cap === "tokens" && /today's AI budget is used up/.test(tokenRefusal.message) && (await todaysUsage(T)).tokens === 105_000 && (await todaysUsage(T)).runs === 1,
    JSON.stringify([tokenRefusal, await todaysUsage(T)]),
  );
  check("the next day the token budget starts over", (await reserveRun({ ip: "7.7.7.9", now: T + DAY })).ok);

  // ---- the run route ----
  await freshCounters();
  caps({ CAP_RUNS_PER_IP_HOUR: 2 });
  // As 067 will do on the deployed site: a cap of 2, already used by this address.
  await reserveRun({ ip: "8.8.8.8" });
  await reserveRun({ ip: "8.8.8.8" });
  const refused = await runPost(post({ message: "Honolulu to Seattle Dec 11-15, $1,500" }, "8.8.8.8"));
  const refusedBody = (await refused.json()) as { error?: string; limit?: string };
  check("the run route answers 429 with the cap's message, before any model call", refused.status === 429 && refusedBody.limit === "ip" && /^Demo limit reached/.test(refusedBody.error ?? ""), JSON.stringify(refusedBody));
  const badInput = await runPost(post({ message: " " }, "8.8.8.8"));
  check("a request with bad input is refused for that first, without using a search", badInput.status === 400);

  const blocker = path.join(await freshCounters(), "not-a-folder");
  await writeFile(blocker, "");
  process.env.SMARTTRIP_COUNTERS_DIR = path.join(blocker, "counters");
  const consoleError = console.error;
  const logs: string[] = [];
  console.error = (...args: unknown[]) => void logs.push(args.join(" "));
  const unavailable = await runPost(post({ message: "Honolulu to Seattle Dec 11-15, $1,500" }, "9.9.9.9"));
  console.error = consoleError;
  check("when the caps can't be counted, nothing is spent: 503", unavailable.status === 503 && /Live search is unavailable right now/.test(((await unavailable.json()) as { error: string }).error) && logs.some((l) => /\[caps\]/.test(l)), logs.join(" | "));

  // Redis unreachable (Issue 063): the same refusal, and the token stays out of the log.
  const storageEnv = { SMARTTRIP_STORAGE: process.env.SMARTTRIP_STORAGE, KV_REST_API_URL: process.env.KV_REST_API_URL, KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN };
  Object.assign(process.env, { SMARTTRIP_STORAGE: "redis", KV_REST_API_URL: "http://127.0.0.1:9", KV_REST_API_TOKEN: "caps-test-token" });
  const redisLogs: string[] = [];
  console.error = (...args: unknown[]) => void redisLogs.push(args.join(" "));
  const redisDown = await runPost(post({ message: "Honolulu to Seattle Dec 11-15, $1,500" }, "9.9.9.8"));
  console.error = consoleError;
  for (const [k, v] of Object.entries(storageEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  check(
    "when Redis can't be reached, nothing is spent: 503, logged without the token",
    redisDown.status === 503 && redisLogs.some((l) => /\[caps\].*Redis/.test(l)) && !redisLogs.join(" ").includes("caps-test-token"),
    `${redisDown.status} | ${redisLogs.join(" | ")}`,
  );

  // ---- a finished run adds its tokens ----
  await freshCounters();
  caps({});
  process.env.SMARTTRIP_RUNS_DIR = await mkdtemp(path.join(tmpdir(), "smarttrip-runs-"));
  const turns: FakeTurn[] = [
    { calls: [{ name: "recordRequest", args: { origin: "Honolulu", destinations: ["Seattle"], destinationsFromIdeas: false, departDate: "2027-12-11", returnDate: "2027-12-15", travelers: 2, travelersDefaulted: false, budget: 1600, preferences: [], question: null } }] },
    { calls: [{ name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2027-12-11", returnDate: "2027-12-15" } }, { name: "searchHotels", args: { destination: "SEA", checkIn: "2027-12-11", checkOut: "2027-12-15", travelers: 2 } }] },
    { calls: [{ name: "presentTrips", args: { budget: 1600, travelers: 2, trips: [{ flightId: "f003", hotelId: "h002", reason: "Walkable hotel." }] } }] },
    { text: "Done." },
  ];
  // The scripted model, reporting 1,000 prompt and 50 completion tokens per call.
  const scripted = fakeLlm(turns);
  const counted = {
    chat: {
      completions: {
        create: async (...args: Parameters<typeof scripted.chat.completions.create>) => ({
          ...(await (scripted.chat.completions.create as (...a: unknown[]) => Promise<object>)(...args)),
          usage: { prompt_tokens: 1000, completion_tokens: 50 },
        }),
      },
    },
  } as unknown as Pick<OpenAI, "chat">;
  await new Response(runStream(await prepareRun({ message: "Honolulu to Seattle" }), { llm: counted })).text();
  check("a finished run adds its tokens to the day's count (4 calls x 1,050)", (await todaysUsage()).tokens === 4200, JSON.stringify(await todaysUsage()));

  caps({});
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll cap checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
