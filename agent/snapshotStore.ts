import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { projectRoot } from "../mcp-server/lib/projectRoot";
import type { SavedRun } from "./runStore";

/**
 * Saved suggested trips (Issue 064): finished runs of the landing page's idea cards, captured once by
 * `npm run snapshot` and kept in the repo as data/snapshots/<airport>.json. They ship with the build, so anyone can
 * open one with no live calls and no shared storage, and they are read-only.
 */

/** What a snapshot file holds: where it came from, and the run as the browser may see it (see publicRun). */
export type Snapshot = {
  snapshot: {
    /** The idea card's airport code, which is also the file name. */
    idea: string;
    title: string;
    /** When the search ran (ISO). */
    capturedAt: string;
    /** The airport the trip starts from. */
    origin: string;
    /** The card's sentence as it was searched, with the origin and concrete dates filled in. */
    message: string;
    departDate: string;
    returnDate: string;
  };
  /** A run with no conversation, no stored search results and no departure tokens. */
  run: Omit<SavedRun, "messages" | "results" | "savedSearch">;
};

/** data/snapshots, or SMARTTRIP_SNAPSHOTS_DIR (tests). */
export const snapshotsDir = () => process.env.SMARTTRIP_SNAPSHOTS_DIR || path.join(projectRoot(), "data/snapshots");

// The files only change with a new build, so they're read once per folder.
const loaded = new Map<string, Map<string, Snapshot>>();

/** Every snapshot by run id. A file that can't be read is logged and skipped, so one bad file can't hide the rest. */
export function loadSnapshots(): Map<string, Snapshot> {
  const dir = snapshotsDir();
  const cached = loaded.get(dir);
  if (cached) return cached;
  const byRunId = new Map<string, Snapshot>();
  // The folder is computed, so it is left out of the build's tracing; next.config.ts ships data/snapshots instead.
  const files = existsSync(/*turbopackIgnore: true*/ dir) ? readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => f.endsWith(".json")) : [];
  for (const file of files) {
    try {
      const snap = JSON.parse(readFileSync(/*turbopackIgnore: true*/ path.join(dir, file), "utf8")) as Snapshot;
      if (typeof snap?.run?.runId !== "string" || typeof snap?.snapshot?.idea !== "string") throw new Error("not a snapshot");
      byRunId.set(snap.run.runId, snap);
    } catch (err) {
      console.error(`[snapshots] skipped ${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  loaded.set(dir, byRunId);
  return byRunId;
}

/** Forgets the files read, so the next call reads them again (the snapshot script and tests write new ones). */
export function reloadSnapshots(): void {
  loaded.clear();
}

/** True when this run id is a saved suggested trip. */
export const isSnapshot = (runId: string) => loadSnapshots().has(runId);

/** The snapshot's run in the shape the pages use, or null. It has no conversation, so it can't be continued as is. */
export function snapshotRun(runId: string): SavedRun | null {
  const snap = loadSnapshots().get(runId);
  return snap ? { ...snap.run, messages: [], results: [], savedSearch: { capturedAt: snap.snapshot.capturedAt } } : null;
}

/** Shown for a snapshot trip whose return flights weren't saved with it. */
export const SNAPSHOT_RETURNS = "Return flights were saved only for this search's best match. Run a live search to see them for this trip.";
