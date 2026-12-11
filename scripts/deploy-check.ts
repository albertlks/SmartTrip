/**
 * Checks a deployed SmartTrip (Issue 066) without spending anything: every request is a page load or one the server
 * refuses. It checks that the saved suggested trips open, that live search is off (or, with --live, that it needs the
 * code), that errors don't show server details, that the security headers are sent, and that the site is protected.
 *
 * Usage: npm run deploy:check -- https://your-project.vercel.app [--live] [--public]
 * --public: the site is meant to be open (Vercel's Standard Protection leaves production public), so a visit without
 * the bypass secret must load instead of being refused.
 * With Vercel's deployment protection on, put the Protection Bypass for Automation secret in .env.local as
 * VERCEL_AUTOMATION_BYPASS_SECRET. It is sent as a header and never printed.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { config } from "dotenv";
import { loadSnapshots } from "../agent/snapshotStore";
import { SECURITY_HEADERS } from "../next.config";
import { looksInternal } from "../mcp-server/lib/publicText";
import { projectRoot } from "../mcp-server/lib/projectRoot";

config({ path: [path.join(projectRoot(), ".env.local"), path.join(projectRoot(), ".env")], quiet: true });

const base = process.argv.slice(2).find((a) => /^https?:\/\//.test(a))?.replace(/\/+$/, "");
const live = process.argv.includes("--live");
const open = process.argv.includes("--public");
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

/** Names that must never reach a visitor, in any response. */
const LEAKS = /SERPAPI_API_KEY|OPENROUTER_API_KEY|LLM_API_KEY|KV_REST_API|SMARTTRIP_SESSION_SECRET|SMARTTRIP_ACCESS_CODE|\.env\.local|VERCEL_AUTOMATION_BYPASS_SECRET/;

async function request(pathname: string, init: RequestInit & { noBypass?: boolean } = {}) {
  const headers = new Headers(init.headers);
  if (bypass && !init.noBypass) headers.set("x-vercel-protection-bypass", bypass);
  const res = await fetch(`${base}${pathname}`, { ...init, headers, redirect: "manual" });
  const text = await res.text();
  if (bypass && text.includes(bypass)) throw new Error(`${pathname} echoed the bypass secret back.`);
  return { res, text, json: () => JSON.parse(text) as Record<string, unknown> };
}

const postJson = (pathname: string, body: unknown) =>
  request(pathname, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function main() {
  if (!base) throw new Error("Give the site's address, e.g. npm run deploy:check -- https://your-project.vercel.app");
  console.log(`Checking ${base} (${live ? "live search on, behind the code" : "live search off"})${bypass ? ", with the bypass secret" : ""}.\n`);

  // ---- protection ----
  if (open) {
    const { res } = await request("/", { noBypass: true });
    check("the site is public: a visit without the bypass secret loads (200)", res.status === 200, `status ${res.status}`);
  } else if (bypass) {
    const { res } = await request("/", { noBypass: true });
    // Vercel Authentication answers a browser-less visit with 401, or a redirect to its login (vercel.com/sso-api).
    const toLogin = (res.status === 302 || res.status === 307) && /^https:\/\/vercel\.com\/sso/.test(res.headers.get("location") ?? "");
    check("without the bypass secret, Vercel's protection refuses the visit", res.status === 401 || res.status === 403 || toLogin, `status ${res.status}`);
  } else {
    console.log("SKIP  protection (no VERCEL_AUTOMATION_BYPASS_SECRET in .env.local)");
  }

  // ---- the landing page and headers ----
  const home = await request("/");
  check("the landing page loads", home.res.status === 200, `status ${home.res.status}`);
  check("its idea cards link to saved searches", home.text.includes("Saved search ·"));
  check("no X-Powered-By header", !home.res.headers.has("x-powered-by"));
  for (const { key, value } of SECURITY_HEADERS) {
    check(`header ${key}: ${value}`, home.res.headers.get(key) === value, `got ${home.res.headers.get(key)}`);
  }

  // ---- the saved suggested trips ----
  const snapshots = [...loadSnapshots().values()];
  check("this checkout has saved suggested trips to look for", snapshots.length > 0);
  for (const { snapshot, run } of snapshots) {
    const page = await request(`/results/${run.runId}`);
    check(`${snapshot.idea}: its results page opens as a saved search`, page.res.status === 200 && page.text.includes("Saved search from"), `status ${page.res.status}`);
  }
  const first = snapshots.find((s) => s.run.trips?.[0] && s.run.returns?.[s.run.trips[0].tripId]);
  if (first) {
    const best = first.run.trips![0].tripId;
    const returns = await request(`/api/run/${first.run.runId}/trips/${best}/return`, { method: "POST" });
    const body = returns.json() as { options?: unknown[] };
    check(`${first.snapshot.idea}: the best match's saved return flights are served`, returns.res.status === 200 && (body.options?.length ?? 0) > 0, returns.text.slice(0, 200));
  }

  // ---- live search ----
  const state = (await request("/api/access")).json().state;
  check(`the access state is "${live ? "locked" : "off"}"`, state === (live ? "locked" : "off"), `got ${String(state)}`);
  const run = await postJson("/api/run", { message: "Honolulu to Seattle, Dec 11-15, $1,500" });
  const runBody = run.json();
  check(
    `a search without the code is refused before anything is spent (401, access ${live ? "required" : "off"})`,
    run.res.status === 401 && runBody.access === (live ? "required" : "off"),
    `${run.res.status} ${run.text.slice(0, 200)}`,
  );
  const guess = await postJson("/api/access", { code: "not-the-code" });
  // With live search on, a lockout from an earlier caps:check (429) is a refusal too.
  check(
    live ? "a wrong code is refused (401, or 429 while this address is locked out)" : "codes aren't accepted while live search is off (403)",
    live ? guess.res.status === 401 || guess.res.status === 429 : guess.res.status === 403,
    `${guess.res.status} ${guess.text.slice(0, 200)}`,
  );

  // ---- unknown ids, and what errors show ----
  const missing = randomUUID();
  // The page shell streams before the run is looked up, so an unknown run can arrive as a 200 carrying Next.js's
  // not-found page and a noindex tag, rather than a 404 status.
  const missingPage = await request(`/results/${missing}`);
  check(
    "an unknown results page shows not found (404, or streamed with noindex)",
    missingPage.res.status === 404 || (missingPage.res.status === 200 && missingPage.text.includes("This page could not be found") && missingPage.text.includes("noindex")),
    `status ${missingPage.res.status}`,
  );
  const missingApi = await request(`/api/run/${missing}`);
  check("an unknown run in the API is a 404", missingApi.res.status === 404);
  const apiTexts = [run.text, guess.text, missingApi.text];
  check("API errors show no environment names, paths or stack frames", !apiTexts.some(looksInternal), apiTexts.filter(looksInternal).join(" | ").slice(0, 300));
  check("no response names a key, a secret or .env.local", ![home.text, ...apiTexts].some((t) => LEAKS.test(t)));

  console.log(failures === 0 ? "\nAll deploy checks passed." : `\n${failures} deploy check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
