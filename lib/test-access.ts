// Run with: npx tsx lib/test-access.ts
// No LLM or API calls: the access code for live searches (Issue 060). Sessions are signed and checked here; the
// access, run and return-flight routes are called as functions with hand-made requests, and every request that
// gets through the gate is one that stops before any model call or search.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { fakeLlm, type FakeTurn } from "../agent/fakeLlm";
import { getRun, saveRun } from "../agent/runStore";
import { prepareRun, runStream } from "../agent/runService";
import { DELETE, GET, POST as accessPost } from "../app/api/access/route";
import { POST as returnPost } from "../app/api/run/[runId]/trips/[tripId]/return/route";
import { POST as runPost } from "../app/api/run/route";
import { proxy } from "../proxy";
import { ACCESS_COOKIE, accessConfig, accessOf, codeMatches, cookieFrom, createSession, requireAccess, SESSION_DAYS, verifySession } from "./access";
import { MAX_WRONG_GUESSES } from "./accessAttempts";
import { AccessRequiredError, startRun } from "./runClient";

process.env.SMARTTRIP_WEATHER = "fixture";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

const CODE = "harbor-lights-42";
const SECRET = "s".repeat(32);
const locked = { mode: "locked" as const, code: CODE, secret: SECRET };
const DAY = 24 * 60 * 60 * 1000;

const env = (vars: Record<string, string | undefined>) => ({ ...vars }) as NodeJS.ProcessEnv;

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else (process.env as Record<string, string>)[k] = v;
  }
}

const post = (url: string, init: { body?: string; type?: string; cookie?: string; ip?: string } = {}) =>
  new Request(`http://localhost${url}`, {
    method: "POST",
    headers: {
      ...(init.type !== undefined ? { "Content-Type": init.type } : { "Content-Type": "application/json" }),
      ...(init.cookie ? { Cookie: init.cookie } : {}),
      ...(init.ip ? { "X-Forwarded-For": `${init.ip}, 10.0.0.1` } : {}),
    },
    body: init.body,
  });
const statusAndBody = async (res: Response) => [res.status, (await res.json()) as Record<string, unknown>] as const;

async function main() {
  // ---- configuration ----
  check("no code in development: nothing is locked", accessConfig(env({ NODE_ENV: "development" })).mode === "open");
  const prodNoCode = accessConfig(env({ NODE_ENV: "production" }));
  check("no code in production: live search is off, never open", prodNoCode.mode === "off" && /SMARTTRIP_ACCESS_CODE is not set/.test(prodNoCode.reason));
  const weak = accessConfig(env({ SMARTTRIP_ACCESS_CODE: CODE, SMARTTRIP_SESSION_SECRET: "short" }));
  check("a code with a short secret: off, saying why", weak.mode === "off" && /at least 32 characters/.test(weak.reason));
  check("a code and a long secret: locked", accessConfig(env({ SMARTTRIP_ACCESS_CODE: ` ${CODE} `, SMARTTRIP_SESSION_SECRET: SECRET })).mode === "locked");

  // ---- sessions ----
  const now = Date.UTC(2026, 11, 10);
  const { value, session } = createSession(locked, now);
  const back = verifySession(value, locked, now + DAY);
  check("a new session verifies, with its id and a 7-day expiry", back?.sid === session.sid && session.exp === now + SESSION_DAYS * DAY, JSON.stringify(back));
  check("two sessions get different ids", createSession(locked, now).session.sid !== session.sid);
  check("an expired session is refused", verifySession(value, locked, session.exp) === null);
  const [payload, signature] = value.split(".");
  const forged = Buffer.from(JSON.stringify({ sid: "x", exp: now + 365 * DAY })).toString("base64url");
  check("a session with an edited payload is refused", verifySession(`${forged}.${signature}`, locked, now) === null);
  check("a session with an edited signature is refused", verifySession(`${payload}.${signature.slice(0, -2)}xx`, locked, now) === null);
  check("a session signed with another secret is refused", verifySession(value, { ...locked, secret: "t".repeat(32) }, now) === null);
  check("changing the code signs every session out", verifySession(value, { ...locked, code: "new-code" }, now) === null);
  check("malformed values are refused", [undefined, "", "abc", "a.b.c", ".", `${payload}.`].every((v) => verifySession(v, locked, now) === null));

  // ---- codes and cookies ----
  check("the code matches as typed, ignoring surrounding spaces", codeMatches(CODE, CODE) && codeMatches(`  ${CODE} `, CODE));
  check("a wrong code, a prefix or an empty code doesn't match", !codeMatches("harbor-lights-43", CODE) && !codeMatches("harbor", CODE) && !codeMatches("", CODE));
  check("the session cookie is read among others", cookieFrom(`theme=dark; ${ACCESS_COOKIE}=${encodeURIComponent(value)}; x=1`) === value && cookieFrom("theme=dark") === undefined && cookieFrom(null) === undefined);
  const cookie = `${ACCESS_COOKIE}=${value}`;
  check("access states: open, unlocked, locked, off", [
    accessOf(null, { mode: "open" }).state,
    accessOf(cookie, locked, now).state,
    accessOf("other=1", locked, now).state,
    accessOf(cookie, { mode: "off", reason: "x" }, now).state,
  ].join() === "open,unlocked,locked,off");

  // ---- the gate ----
  const gate = (config: Parameters<typeof requireAccess>[1], c?: string) => requireAccess(post("/api/run", { cookie: c }), config);
  check("open: requests go through", gate({ mode: "open" }) === null);
  const freshCookie = `${ACCESS_COOKIE}=${createSession(locked).value}`;
  check("locked with a valid session: requests go through", gate(locked, freshCookie) === null);
  const [noCode, noCodeBody] = await statusAndBody(gate(locked)!);
  check("locked without a session: 401 asking for the code", noCode === 401 && noCodeBody.access === "required" && /needs an access code/.test(String(noCodeBody.error)), JSON.stringify(noCodeBody));
  const consoleError = console.error;
  console.error = () => {};
  const [offStatus, offBody] = await statusAndBody(gate({ mode: "off", reason: "test" }, freshCookie)!);
  console.error = consoleError;
  check("off: 401 saying live search is off, even with a session", offStatus === 401 && offBody.access === "off", JSON.stringify(offBody));

  // ---- the routes, with a code configured ----
  setEnv({
    SMARTTRIP_ACCESS_CODE: CODE,
    SMARTTRIP_SESSION_SECRET: SECRET,
    SMARTTRIP_COUNTERS_DIR: await mkdtemp(path.join(tmpdir(), "smarttrip-counters-")),
    SMARTTRIP_RUNS_DIR: await mkdtemp(path.join(tmpdir(), "smarttrip-runs-")),
  });

  const proxied = proxy(new NextRequest(post("/api/run")));
  check("proxy: a POST to /api/run without a session gets 401", proxied?.status === 401);
  check("proxy: a GET passes", proxy(new NextRequest("http://localhost/api/run")) === undefined);

  const [lockedStatus, lockedBody] = await statusAndBody(await runPost(post("/api/run", { body: JSON.stringify({ message: "Honolulu to Seattle" }) })));
  check("the run route checks the session itself, not only the proxy", lockedStatus === 401 && lockedBody.access === "required");
  const plain = await runPost(post("/api/run", { body: "hello", type: "text/plain", cookie: freshCookie }));
  check("the run route accepts only JSON", plain.status === 415);
  const [emptyStatus, emptyBody] = await statusAndBody(await runPost(post("/api/run", { body: JSON.stringify({ message: " " }), cookie: freshCookie })));
  check("with a session the run route goes on to check the request (400 here, before any model call)", emptyStatus === 400 && /Type a trip request/.test(String(emptyBody.error)), JSON.stringify(emptyBody));

  check("GET /api/access says locked, then unlocked with a session", (await (await GET(new Request("http://localhost/api/access"))).json()).state === "locked" &&
    (await (await GET(new Request("http://localhost/api/access", { headers: { Cookie: freshCookie } }))).json()).state === "unlocked");
  check("POST /api/access accepts only JSON", (await accessPost(post("/api/access", { body: "code=x", type: "application/x-www-form-urlencoded", ip: "1.1.1.1" }))).status === 415);
  check("POST /api/access with no code is a 400", (await accessPost(post("/api/access", { body: JSON.stringify({ code: " " }), ip: "1.1.1.1" }))).status === 400);

  const guesses: string[] = [];
  for (let i = 1; i < MAX_WRONG_GUESSES; i++) {
    const [s, b] = await statusAndBody(await accessPost(post("/api/access", { body: JSON.stringify({ code: `guess-${i}` }), ip: "2.2.2.2" })));
    guesses.push(`${s} ${b.error}`);
  }
  check(
    "wrong codes get 401 and count down the tries left",
    guesses[0] === "401 That code isn't right. 4 tries left." && guesses[3] === "401 That code isn't right. 1 try left.",
    guesses.join(" | "),
  );
  const fifth = await accessPost(post("/api/access", { body: JSON.stringify({ code: "guess-5" }), ip: "2.2.2.2" }));
  const blockedRight = await accessPost(post("/api/access", { body: JSON.stringify({ code: CODE }), ip: "2.2.2.2" }));
  check("the 5th wrong code blocks the address, even for the right code, for 15 minutes", fifth.status === 429 && blockedRight.status === 429);

  const unlocked = await accessPost(post("/api/access", { body: JSON.stringify({ code: CODE }), ip: "3.3.3.3" }));
  const setCookie = unlocked.headers.get("set-cookie") ?? "";
  const issued = decodeURIComponent(/smarttrip_access=([^;]+)/.exec(setCookie)?.[1] ?? "");
  check(
    "the right code from another address sets an httpOnly, SameSite=Lax cookie for 7 days",
    unlocked.status === 200 && /HttpOnly/i.test(setCookie) && /SameSite=lax/i.test(setCookie) && /Max-Age=604800/.test(setCookie) && /Path=\//.test(setCookie) &&
      verifySession(issued, locked) !== null,
    setCookie,
  );
  const nodeEnv = process.env.NODE_ENV;
  setEnv({ NODE_ENV: "production" });
  const prodCookie = (await accessPost(post("/api/access", { body: JSON.stringify({ code: CODE }), ip: "4.4.4.4" }))).headers.get("set-cookie") ?? "";
  setEnv({ NODE_ENV: nodeEnv });
  check("the cookie is Secure in production, and not in development (http://localhost)", /;\s*Secure/i.test(prodCookie) && !/;\s*Secure/i.test(setCookie), prodCookie);
  // Redis unreachable (Issue 063): no code is checked, because wrong guesses couldn't be counted.
  const storageEnv = { SMARTTRIP_STORAGE: process.env.SMARTTRIP_STORAGE, KV_REST_API_URL: process.env.KV_REST_API_URL, KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN };
  setEnv({ SMARTTRIP_STORAGE: "redis", KV_REST_API_URL: "http://127.0.0.1:9", KV_REST_API_TOKEN: "access-test-token" });
  const accessLogs: string[] = [];
  const consoleErrorBefore = console.error;
  console.error = (...args: unknown[]) => void accessLogs.push(args.join(" "));
  const [downStatus, downBody] = await statusAndBody(await accessPost(post("/api/access", { body: JSON.stringify({ code: CODE }), ip: "5.5.5.5" })));
  console.error = consoleErrorBefore;
  setEnv(storageEnv);
  check(
    "with storage down, even the right code gets 503 (guessing stays limited), logged without the token",
    downStatus === 503 && /can't be checked right now/.test(String(downBody.error)) && accessLogs.some((l) => /\[access\]/.test(l)) && !accessLogs.join(" ").includes("access-test-token"),
    `${downStatus} ${JSON.stringify(downBody)} | ${accessLogs.join(" | ")}`,
  );
  const signedOut = (await DELETE()).headers.get("set-cookie") ?? "";
  check("DELETE /api/access clears the cookie", /smarttrip_access=;/.test(signedOut) && /Max-Age=0/.test(signedOut), signedOut);

  // ---- return flights: only a live lookup needs the code ----
  const turns: FakeTurn[] = [
    { calls: [{ name: "recordRequest", args: { origin: "Honolulu", destinations: ["Seattle"], destinationsFromIdeas: false, departDate: "2027-12-11", returnDate: "2027-12-15", travelers: 2, travelersDefaulted: false, budget: 1600, preferences: [], question: null } }] },
    { calls: [{ name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2027-12-11", returnDate: "2027-12-15" } }, { name: "searchHotels", args: { destination: "SEA", checkIn: "2027-12-11", checkOut: "2027-12-15", travelers: 2 } }] },
    { calls: [{ name: "presentTrips", args: { budget: 1600, travelers: 2, trips: [{ flightId: "f003", hotelId: "h002", reason: "Walkable hotel." }] } }] },
    { text: "Done." },
  ];
  const text = await new Response(runStream(await prepareRun({ message: "Honolulu to Seattle" }), { llm: fakeLlm(turns) })).text();
  const runId = (JSON.parse(text.split("\n")[0]) as { runId: string }).runId;
  const run = (await getRun(runId))!;
  const params = (id: string) => ({ params: Promise.resolve({ runId: id, tripId: "t1" }) }) as never;
  const sample = await returnPost(post(`/api/run/${runId}/trips/t1/return`, { body: "" }), params(runId));
  const sampleBody = (await sample.json()) as object;
  // Sample flights have no return options; the point is that the answer is the route's own, not the code form.
  check(
    "a sample-data trip's return lookup isn't locked (it answers with its own message, not 401)",
    sample.status === 200 && !("access" in sampleBody) && /sample flights have none/.test(JSON.stringify(sampleBody)),
    `${sample.status} ${JSON.stringify(sampleBody).slice(0, 200)}`,
  );
  const liveId = "00000000-0000-4000-8000-0000000a11fe";
  await saveRun({ ...run, runId: liveId, returns: undefined, trips: run.trips!.map((t) => ({ ...t, flight: { ...t.flight, source: "serpapi" as const } })) });
  const [liveStatus, liveBody] = await statusAndBody(await returnPost(post(`/api/run/${liveId}/trips/t1/return`, { body: "" }), params(liveId)));
  check("a live return lookup without the code gets 401 before any search", liveStatus === 401 && liveBody.access === "required", JSON.stringify(liveBody));
  await saveRun({ ...(await getRun(liveId))!, returns: { t1: run.returns?.t1 ?? { source: "serpapi", options: [], cache: "hit", fetchedAt: Date.now() } as never } });
  check("saved return flights stay open without the code", (await returnPost(post(`/api/run/${liveId}/trips/t1/return`, { body: "" }), params(liveId))).status === 200);

  // ---- the browser side ----
  const refusing = (async () => Response.json({ error: "Live search needs an access code.", access: "required" }, { status: 401 })) as unknown as typeof fetch;
  const refused = await startRun("hi", null, () => {}, refusing).then(
    () => null,
    (err: unknown) => err,
  );
  check("startRun turns the 401 into AccessRequiredError, so the page shows the code form", refused instanceof AccessRequiredError && refused.access === "required");

  setEnv({ SMARTTRIP_ACCESS_CODE: undefined, SMARTTRIP_SESSION_SECRET: undefined });
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll access checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
