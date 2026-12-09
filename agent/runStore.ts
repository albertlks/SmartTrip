import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type OpenAI from "openai";
import type { ReturnFlights } from "../mcp-server/lib/returnFlights";
import type { Revision } from "../mcp-server/lib/revisions";
import type { StoredResult } from "../mcp-server/lib/runContext";
import type { Trip } from "../mcp-server/lib/trips";
import { projectRoot } from "../mcp-server/lib/projectRoot";
import { writeFileAtomic } from "../mcp-server/lib/writeAtomic";
import type { TripRequest } from "./recordRequest";
import type { AgentResult, AgentStatus, TraceEntry } from "./runAgent";

/** Everything the results and detail pages need about one run, plus the conversation for a follow-up. */
export type SavedRun = {
  runId: string;
  /** The run this one continues (an answer to its question, or a refine). */
  parentRunId?: string;
  createdAt: string;
  status: AgentStatus | "error";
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
};

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** SMARTTRIP_RUNS_DIR lets tests use a temporary folder instead of data/runs/. */
const runsDir = () => process.env.SMARTTRIP_RUNS_DIR ?? path.join(projectRoot(), "data/runs");

// Runs are kept in memory for speed and on disk so they survive a restart.
const memory = new Map<string, SavedRun>();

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
  memory.set(run.runId, run);
  const dir = runsDir();
  await mkdir(dir, { recursive: true });
  await writeFileAtomic(path.join(dir, `${run.runId}.json`), JSON.stringify(run));
}

export async function saveRun(run: SavedRun): Promise<void> {
  if (!isRunId(run.runId)) throw new Error(`Invalid run id "${run.runId}".`);
  return inQueue(run.runId, () => write(run));
}

/**
 * Applies a change to the latest saved copy of a run and saves it, inside the run's queue, so two updates (for
 * example two trips' return flights arriving together) both survive. Returns the saved run, or null if it is unknown.
 */
export async function updateRun(runId: string, change: (latest: SavedRun) => SavedRun): Promise<SavedRun | null> {
  if (!isRunId(runId)) return null;
  return inQueue(runId, async () => {
    const latest = await getRun(runId);
    if (!latest) return null;
    const updated = change(latest);
    await write(updated);
    return updated;
  });
}

/** The saved run, or null if the id is invalid or unknown. A file that exists but can't be read is logged. */
export async function getRun(runId: string): Promise<SavedRun | null> {
  if (!isRunId(runId)) return null;
  const cached = memory.get(runId);
  if (cached) return cached;
  const file = path.join(runsDir(), `${runId}.json`);
  let run: SavedRun;
  try {
    run = JSON.parse(await readFile(file, "utf8")) as SavedRun;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`[runs] could not read ${runId}.json: ${err instanceof Error ? err.message : String(err)}`);
    }
    return null;
  }
  memory.set(runId, run);
  return run;
}

/** Forgets the in-memory copies (for tests that simulate a server restart). */
export function clearRunMemory(): void {
  memory.clear();
}

/**
 * What the browser may see: no internal conversation or search results, and no SerpApi departure tokens
 * (the return-flight route reads those on the server).
 */
export function publicRun(run: SavedRun) {
  const { messages: _messages, results: _results, ...rest } = run;
  return {
    ...rest,
    trips:
      run.trips?.map((t) => {
        const { departureToken: _token, ...flight } = t.flight;
        return { ...t, flight };
      }) ?? null,
  };
}
