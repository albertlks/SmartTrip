import type OpenAI from "openai";
import type { ReturnFlights } from "../mcp-server/lib/returnFlights";
import type { Revision } from "../mcp-server/lib/revisions";
import type { StoredResult } from "../mcp-server/lib/runContext";
import type { Trip } from "../mcp-server/lib/trips";
import { forVisitors, RUN_FAILED, STEP_FAILED } from "../mcp-server/lib/publicText";
import { storageFor } from "../mcp-server/lib/storage";
import { isSnapshot, snapshotRun } from "./snapshotStore";
import type { TripRequest } from "./recordRequest";
import type { AgentResult, AgentStatus, StopReason, TraceEntry } from "./runAgent";

/** Everything the results and detail pages need about one run, plus the conversation for a follow-up. */
export type SavedRun = {
  runId: string;
  /** The run this one continues (an answer to its question, or a refine). */
  parentRunId?: string;
  createdAt: string;
  status: AgentStatus | "error";
  /** Which limit stopped the run, when status is stopped_early (Issue 059). Absent in older runs: the step cap. */
  stopReason?: StopReason;
  /** The user's message for this run. */
  message: string;
  request: TripRequest | null;
  trips: Trip[] | null;
  answer: string | null;
  /** Over-budget revision rounds, in order (Issue 053). Absent in older runs and runs that failed. */
  revisions?: Revision[];
  trace: TraceEntry[];
  usage: AgentResult["usage"];
  /** The conversation without the system prompt, so a follow-up can continue it. Never sent to the browser. */
  messages: OpenAI.Chat.ChatCompletionMessageParam[];
  /** The conversation's search results, so a follow-up can reuse their ids. Never sent to the browser. Absent in older runs. */
  results?: StoredResult[];
  /** Return-flight options by tripId, saved the first time each trip's returns are fetched. */
  returns?: Record<string, ReturnFlights>;
  /** A readable reason when status is "error". */
  error?: string;
  /** Set on saved suggested trips (Issue 065): when the search ran, for the "Saved search" note and badges. */
  savedSearch?: { capturedAt: string };
};

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Runs live in the "runs" storage area: data/runs locally (or SMARTTRIP_RUNS_DIR), one entry per run id. Nothing is
// kept in this process's memory, so a server with several instances (Issue 063) always reads the latest copy.
const store = () => storageFor("runs");

/** Days a saved run is kept, from its last save: SMARTTRIP_RUN_TTL_DAYS (default 30; 0 keeps runs forever). */
export function runTtlSeconds(): number | undefined {
  const raw = process.env.SMARTTRIP_RUN_TTL_DAYS?.trim();
  const days = raw === undefined || raw === "" ? 30 : Number(raw);
  if (!Number.isFinite(days) || days < 0) throw new Error(`SMARTTRIP_RUN_TTL_DAYS must be a number of days (0 for no expiry), not "${raw}".`);
  return days === 0 ? undefined : Math.round(days * 24 * 60 * 60);
}

/** Only UUIDs are valid, so an id can never point outside the runs folder. */
export const isRunId = (id: string) => RUN_ID.test(id);

// Saves and updates of one run wait their turn, so two of them can't interleave or overwrite each other.
const queues = new Map<string, Promise<unknown>>();

function inQueue<T>(runId: string, work: () => Promise<T>): Promise<T> {
  // Each link runs whether or not the one before it failed; a rejected link must never block later saves.
  const result = (queues.get(runId) ?? Promise.resolve()).catch(() => {}).then(work);
  queues.set(runId, result);
  const done = () => {
    if (queues.get(runId) === result) queues.delete(runId);
  };
  result.then(done, done);
  return result;
}

async function write(run: SavedRun): Promise<void> {
  await store().set(run.runId, run, runTtlSeconds());
}

/** Saved suggested trips ship with the build and are never written over (Issue 064). */
function refuseSnapshot(runId: string): void {
  if (isSnapshot(runId)) throw new Error(`Run ${runId} is a saved suggested trip and can't be changed.`);
}

export async function saveRun(run: SavedRun): Promise<void> {
  if (!isRunId(run.runId)) throw new Error(`Invalid run id "${run.runId}".`);
  refuseSnapshot(run.runId);
  return inQueue(run.runId, () => write(run));
}

/**
 * Applies a change to the latest saved copy of a run and saves it, inside the run's queue, so two updates (for
 * example two trips' return flights arriving together) both survive. Returns the saved run, or null if it is unknown.
 */
export async function updateRun(runId: string, change: (latest: SavedRun) => SavedRun): Promise<SavedRun | null> {
  if (!isRunId(runId)) return null;
  refuseSnapshot(runId);
  return inQueue(runId, async () => {
    const latest = await getRun(runId);
    if (!latest) return null;
    const updated = change(latest);
    await write(updated);
    return updated;
  });
}

/**
 * The saved run, or null if the id is invalid, unknown or expired. Saved suggested trips (Issue 064) come from the
 * files shipped with the build, before storage. A stored run that can't be read is logged.
 */
export async function getRun(runId: string): Promise<SavedRun | null> {
  if (!isRunId(runId)) return null;
  const snapshot = snapshotRun(runId);
  if (snapshot) return snapshot;
  try {
    return await store().get<SavedRun>(runId);
  } catch (err) {
    console.error(`[runs] could not read run ${runId}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Removes a saved run (the seed script uses it to drop the copy saved under a random id). */
export async function deleteRun(runId: string): Promise<void> {
  if (isRunId(runId) && !isSnapshot(runId)) await store().delete(runId);
}

/**
 * What the browser may see: no internal conversation or search results, and no SerpApi departure tokens
 * (the return-flight route reads those on the server).
 */
export function publicRun(run: SavedRun) {
  const { messages: _messages, results: _results, ...rest } = run;
  return {
    ...rest,
    // In production, failed steps and errors that name server details show a plain message instead (Issue 062).
    trace: run.trace.map((entry) => (entry.isError ? { ...entry, result: forVisitors(entry.result, STEP_FAILED) } : entry)),
    ...(run.error !== undefined ? { error: forVisitors(run.error, RUN_FAILED) } : {}),
    trips:
      run.trips?.map((t) => {
        const { departureToken: _token, ...flight } = t.flight;
        return { ...t, flight };
      }) ?? null,
  };
}
