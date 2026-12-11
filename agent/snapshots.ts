import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type OpenAI from "openai";
import { pickIdeas } from "../lib/ideas";
import type { Idea } from "./ideas";
import { getReturnFlights } from "./runReturns";
import { prepareRun, runStream, type RunEvent } from "./runService";
import { getRun, publicRun, type SavedRun } from "./runStore";
import { snapshotsDir, type Snapshot } from "./snapshotStore";

/**
 * Capturing saved suggested trips (Issue 064). Each idea card's sentence is searched once, live, from Honolulu,
 * with its vague dates ("6 nights in mid-February") replaced by concrete ones four weeks ahead, and the finished run
 * is saved as data/snapshots/<airport>.json for anyone to open. scripts/snapshot.ts asks before spending.
 */

export const SNAPSHOT_ORIGIN = { city: "Honolulu", code: "HNL" };
export const DAYS_AHEAD = 28;
/** Outbound flights, hotels, and the best match's return flights. */
export const SEARCHES_PER_SNAPSHOT = 3;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** YYYY-MM-DD plus some days, on the calendar (no time zone involved). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const monthOf = (date: string) => Number(date.slice(5, 7));
const label = (date: string, withYear: boolean) =>
  `${MONTHS[monthOf(date) - 1]} ${Number(date.slice(8, 10))}${withYear ? `, ${date.slice(0, 4)}` : ""}`;

/** "Jan 7 to Jan 13, 2027", or with both years when the trip crosses New Year. */
export function dateRange(depart: string, ret: string): string {
  const sameYear = depart.slice(0, 4) === ret.slice(0, 4);
  return `${label(depart, !sameYear)} to ${label(ret, true)}`;
}

const NIGHTS = /(\d+) nights (?:in [^,]+|next month)/;

/**
 * The card's sentence as a snapshot searches it: the origin filled in, and its dates made concrete, DAYS_AHEAD days
 * after today for the card's number of nights. Throws when the sentence has no "N nights in …" to replace.
 */
export function snapshotMessage(idea: Idea, today: string): { message: string; departDate: string; returnDate: string } {
  const match = NIGHTS.exec(idea.prompt);
  if (!match) throw new Error(`The ${idea.airport} card's sentence has no "N nights in …" to give dates to.`);
  const nights = Number(match[1]);
  const departDate = addDays(today, DAYS_AHEAD);
  const returnDate = addDays(departDate, nights);
  const message = idea.prompt.replace("{origin}", SNAPSHOT_ORIGIN.city).replace(NIGHTS, `${nights} nights, ${dateRange(departDate, returnDate)}`);
  return { message, departDate, returnDate };
}

/**
 * The cards to capture by default: those the landing page shows this month that are also in season when the
 * snapshot's trip leaves. The others come back with the reason they were left out.
 */
export function defaultIdeas(ideas: Idea[], today: string): { chosen: Idea[]; skipped: { idea: Idea; reason: string }[] } {
  const departMonth = monthOf(addDays(today, DAYS_AHEAD));
  const shown = pickIdeas(ideas, monthOf(today));
  return {
    chosen: shown.filter((i) => i.months.includes(departMonth)),
    skipped: shown
      .filter((i) => !i.months.includes(departMonth))
      .map((idea) => ({ idea, reason: `not in season in ${MONTHS[departMonth - 1]}, when the trip would leave` })),
  };
}

const TOKEN_KEYS = new Set(["departureToken", "departure_token", "bookingToken", "booking_token"]);

/** A copy of a JSON value without any token fields, at any depth. */
function withoutTokens(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTokens);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([k]) => !TOKEN_KEYS.has(k)).map(([k, v]) => [k, withoutTokens(v)]));
  }
  return value;
}

/** A tool result's text without token fields; text that isn't JSON (a skill, an error) is kept as it is. */
function scrubResult(text: string): string {
  try {
    return JSON.stringify(withoutTokens(JSON.parse(text)));
  } catch {
    return text;
  }
}

/** What would make a snapshot unsafe to publish. Empty means none found. */
export function secretsIn(json: string, secrets: (string | undefined)[] = []): string[] {
  const found: string[] = [];
  if (/departure_?token/i.test(json)) found.push("a departure token");
  if (/booking_?token/i.test(json)) found.push("a booking token");
  if (/api_key/i.test(json)) found.push("an api_key");
  if (/serpapi\.com\/search/i.test(json)) found.push("a SerpApi search URL");
  for (const secret of secrets) if (secret && secret.length >= 8 && json.includes(secret)) found.push("a key from the environment");
  return found;
}

/** The snapshot file for a finished run: the run as publicRun gives it, with tokens also removed from the trace. */
export function buildSnapshot(run: SavedRun, idea: Idea, meta: { message: string; departDate: string; returnDate: string; capturedAt: string }): Snapshot {
  const visible = publicRun(run);
  return {
    snapshot: { idea: idea.airport, title: idea.title, capturedAt: meta.capturedAt, origin: SNAPSHOT_ORIGIN.code, message: meta.message, departDate: meta.departDate, returnDate: meta.returnDate },
    run: { ...visible, trace: visible.trace.map((entry) => ({ ...entry, result: scrubResult(entry.result) })) },
  };
}

export type CaptureResult =
  | { ok: true; snapshot: Snapshot; usage: SavedRun["usage"]; returnsSaved: boolean }
  | { ok: false; error: string; runId?: string };

async function readEvents(stream: ReadableStream<Uint8Array>): Promise<RunEvent[]> {
  const text = await new Response(stream).text();
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as RunEvent);
}

/**
 * Runs one card's search, looks up the best match's return flights, and builds its snapshot (not written yet).
 * Fails without a snapshot when the run doesn't finish with trips, or when the result would publish a secret.
 */
export async function captureSnapshot(
  idea: Idea,
  opts: { today: string; llm?: Pick<OpenAI, "chat">; secrets?: (string | undefined)[]; now?: () => Date },
): Promise<CaptureResult> {
  const { message, departDate, returnDate } = snapshotMessage(idea, opts.today);
  const events = await readEvents(runStream(await prepareRun({ message }), { today: opts.today, ...(opts.llm ? { llm: opts.llm } : {}) }));
  const runId = events.find((e) => e.type === "run")?.runId;
  const last = events.at(-1);
  if (!runId || last?.type !== "done") {
    const why =
      last?.type === "needs_input" ? `the agent asked a question: ${last.question}` : last?.type === "error" ? last.message : `the run ended as ${last?.type ?? "nothing"}`;
    return { ok: false, error: why, runId };
  }
  const run = await getRun(runId);
  const best = run?.trips?.[0];
  if (!run || !best) return { ok: false, error: "the run finished without trips", runId };

  const returns = await getReturnFlights(run, best.tripId);
  const finished = (await getRun(runId)) ?? run;
  const snapshot = buildSnapshot(finished, idea, { message, departDate, returnDate, capturedAt: (opts.now?.() ?? new Date()).toISOString() });
  const problems = secretsIn(JSON.stringify(snapshot), opts.secrets);
  if (problems.length > 0) return { ok: false, error: `not saved: it would publish ${problems.join(", ")}`, runId };
  return { ok: true, snapshot, usage: finished.usage, returnsSaved: Boolean(returns && !("error" in returns)) };
}

/** Writes data/snapshots/<airport>.json (or into dir), replacing the card's earlier snapshot. */
export async function writeSnapshot(snapshot: Snapshot, dir = snapshotsDir()): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${snapshot.snapshot.idea}.json`);
  await writeFile(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  return file;
}
