/**
 * Drives the deployed site like a visitor with the access code (Issue 067), to prove the guardrails hold there:
 * the code unlocks, searches go through up to the per-IP cap and the next one is refused, signing out locks again,
 * and wrong codes lock this address out. Meant for Phase A, with the model pointed at an address that can't answer,
 * so the searches spend nothing; it refuses to go on if a search reaches a real model.
 *
 * Usage: npm run caps:check -- https://your-project.vercel.app [--ip-cap 2] [--skip-lockout]
 * Needs in .env.local: DEPLOY_ACCESS_CODE (the site's code; never printed) and, with deployment protection on,
 * VERCEL_AUTOMATION_BYPASS_SECRET. The lockout step blocks this address from entering codes for 15 minutes, so it
 * runs last.
 */
import path from "node:path";
import { config } from "dotenv";
import { projectRoot } from "../mcp-server/lib/projectRoot";
import { PLANNER_UNAVAILABLE } from "../mcp-server/lib/publicText";

config({ path: [path.join(projectRoot(), ".env.local"), path.join(projectRoot(), ".env")], quiet: true });

const base = process.argv.slice(2).find((a) => /^https?:\/\//.test(a))?.replace(/\/+$/, "");
const capArg = process.argv.indexOf("--ip-cap");
const ipCap = capArg >= 0 ? Number(process.argv[capArg + 1]) : 2;
const skipLockout = process.argv.includes("--skip-lockout");
const code = process.env.DEPLOY_ACCESS_CODE?.trim();
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

/** Never let a secret reach the terminal, even inside an error body. */
const hide = (text: string): string => {
  let out = text;
  for (const secret of [code, bypass]) if (secret) out = out.split(secret).join("[hidden]");
  return out;
};

async function request(pathname: string, init: { method?: string; json?: unknown; cookie?: string } = {}) {
  const headers = new Headers();
  if (bypass) headers.set("x-vercel-protection-bypass", bypass);
  if (init.cookie) headers.set("Cookie", init.cookie);
  if (init.json !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetch(`${base}${pathname}`, {
    method: init.method ?? (init.json !== undefined ? "POST" : "GET"),
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
    redirect: "manual",
  });
  const text = hide(await res.text());
  const json = () => {
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  return { res, text, json };
}

/** The events of a streamed search (newline-delimited JSON). */
const events = (text: string) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as { type: string; message?: string };
      } catch {
        return { type: "unreadable" };
      }
    });

async function main() {
  if (!base) throw new Error("Give the site's address, e.g. npm run caps:check -- https://your-project.vercel.app");
  if (!code) throw new Error("Put the site's access code in .env.local as DEPLOY_ACCESS_CODE.");
  if (!Number.isInteger(ipCap) || ipCap < 1 || ipCap > 5) throw new Error("--ip-cap must be 1 to 5 (the site's CAP_RUNS_PER_IP_HOUR for this test).");
  console.log(`Checking the caps on ${base} (per-IP cap ${ipCap})${bypass ? ", with the bypass secret" : ""}.\n`);

  // ---- the code ----
  check("before the code, live search is locked", (await request("/api/access")).json().state === "locked");
  const unlock = await request("/api/access", { json: { code } });
  const setCookie = unlock.res.headers.getSetCookie().find((c) => c.startsWith("smarttrip_access=")) ?? "";
  const cookie = setCookie.split(";")[0];
  check("the right code unlocks (200) and sets the session cookie", unlock.res.status === 200 && cookie.length > "smarttrip_access=".length, `${unlock.res.status} ${unlock.text.slice(0, 200)}`);
  check(
    "the cookie is httpOnly, SameSite=Lax, and Secure on https",
    /HttpOnly/i.test(setCookie) && /SameSite=Lax/i.test(setCookie) && (!base.startsWith("https:") || /;\s*Secure/i.test(setCookie)),
    setCookie.replace(/=[^;]+/, "=[hidden]"),
  );
  check("with the cookie, live search is unlocked", (await request("/api/access", { cookie })).json().state === "unlocked");

  // ---- searches up to the per-IP cap ----
  for (let i = 1; i <= ipCap + 1; i++) {
    const run = await request("/api/run", { json: { message: `Caps check ${i}: Honolulu to Seattle, Dec 11-15, $1,500` }, cookie });
    if (i <= ipCap) {
      if (run.res.status === 429) {
        check(`search ${i} goes through the caps`, false, `already refused: ${run.json().error}. This hour's cap was used earlier; run again after the next full hour (UTC).`);
        break;
      }
      const stream = events(run.text);
      const last = stream.at(-1);
      // Phase A's model can't answer, so a run ends with the plain unavailable message. Anything else means a real
      // model answered, which this check must not pay for.
      if (!last || stream[0]?.type !== "run") {
        check(`search ${i} starts a run`, false, `${run.res.status} ${run.text.slice(0, 300)}`);
        process.exit(1);
      }
      if (last.type !== "error") {
        check(`search ${i} ends at the unreachable model`, false, `it ended as ${last.type}: a real model may be configured. Stopping so nothing more is spent.`);
        process.exit(1);
      }
      check(`search ${i} passes the caps, then stops at the model with the plain message`, run.res.status === 200 && stream[0]?.type === "run" && last.message === PLANNER_UNAVAILABLE, `${run.res.status} ${run.text.slice(0, 300)}`);
    } else {
      const body = run.json();
      check(
        `search ${i} is refused: 429 "Demo limit reached" for this connection (shared counts, so Redis works)`,
        run.res.status === 429 && body.limit === "ip" && /^Demo limit reached/.test(String(body.error)),
        `${run.res.status} ${run.text.slice(0, 300)}`,
      );
    }
  }

  // ---- signing out ----
  const out = await request("/api/access", { method: "DELETE", cookie });
  const cleared = out.res.headers.getSetCookie().find((c) => c.startsWith("smarttrip_access=")) ?? "";
  check("signing out clears the cookie", out.res.status === 200 && /Max-Age=0/i.test(cleared));
  check("without the cookie, live search is locked again", (await request("/api/access")).json().state === "locked");

  // ---- wrong codes (last: it blocks this address from entering codes for 15 minutes) ----
  if (skipLockout) {
    console.log("SKIP  wrong-code lockout (--skip-lockout)");
  } else {
    // Earlier wrong guesses from this address in the last 15 minutes still count (deploy:check --live makes one), so
    // follow the server's "N tries left" down to the lockout instead of assuming it starts at 4.
    const seen: string[] = [];
    const lefts: number[] = [];
    let lockedOut = false;
    for (let i = 1; i <= 5 && !lockedOut; i++) {
      const guess = await request("/api/access", { json: { code: `wrong-${i}-${Date.now()}` } });
      const left = /(\d+) tr(?:y|ies) left/.exec(String(guess.json().error))?.[1];
      seen.push(guess.res.status === 401 ? `401 (${left ?? "?"} left)` : `${guess.res.status}`);
      if (guess.res.status === 401 && left !== undefined) lefts.push(Number(left));
      else lockedOut = guess.res.status === 429;
      if (guess.res.status !== 401 && guess.res.status !== 429) break;
    }
    const countsDown = lefts.every((n, k) => k === 0 || n === lefts[k - 1] - 1);
    const endsAtOne = lefts.length === 0 || lefts.at(-1) === 1;
    check("wrong codes get 401 counting down the tries left, then this address is locked out (429)", lockedOut && countsDown && endsAtOne, seen.join(", "));
    const blocked = await request("/api/access", { json: { code } });
    check("while locked out, even the right code is refused (429)", blocked.res.status === 429, `${blocked.res.status}`);
  }

  console.log(failures === 0 ? "\nAll cap checks passed." : `\n${failures} cap check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`FAILED: ${hide(err instanceof Error ? err.message : String(err))}`);
  process.exit(1);
});
