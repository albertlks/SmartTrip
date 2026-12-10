import { randomUUID } from "node:crypto";
import type { ActivityRecord } from "./activityProviders";
import type { HotelRecord } from "./data";
import type { FlightRecord } from "./flightProviders";
import type { OpenRevision, Revision } from "./revisions";
import type { Trip } from "./trips";

/** A full search result saved for this run. */
export type StoredResult = FlightRecord | HotelRecord | ActivityRecord;

/**
 * State shared by the tools of one agent run: one per run in the web app and CLI,
 * one per process for the stdio server.
 */
export type RunContext = {
  runId: string;
  /** Full tool results by id, so presentTrips can look up what this run's searches returned. */
  results: Map<string, StoredResult>;
  /** What the user asked for, set by runAgent when recordRequest succeeds; presentTrips checks against it. */
  request?: {
    travelers: number;
    budget: number | null;
    departDate: string | null;
    returnDate: string | null;
    /** Airports the recorded origin can mean (lookupAirport's results); empty when it can't be resolved. */
    originCodes?: string[];
    /** For each recorded destination, the airports it can mean ("New York": JFK, LGA, EWR...); empty when unresolved. */
    destinationCodes?: string[][];
    /** The user's preferences as recorded ("nonstop", "walkable to downtown"); a trip may relax one only by naming it. */
    preferences?: string[];
  };
  /** Skills loadSkill returned in this run, in order; a run may load only a few (MAX_SKILLS_PER_RUN). */
  skillsLoaded?: string[];
  /** Over-budget revision rounds started in this run (budgetGap on an over-budget trip); at most MAX_REVISION_ROUNDS. */
  revisionRounds?: number;
  /** The round in progress: started by budgetGap, closed by the next successful presentTrips. */
  openRevision?: OpenRevision;
  /** Finished rounds, in order: what the best match was, what it became, and what changed. */
  revisions?: Revision[];
  /** The trips from the last successful presentTrips call. */
  trips?: Trip[];
  /** Live SerpApi calls made in this run (cache hits don't count). */
  serpapiCalls: number;
  maxSerpapiCalls: number;
  /** "Today" (YYYY-MM-DD, local) for weather's forecast/last-year split; set by runAgent. Defaults to the real date. */
  today?: string;
  /** Aborted when the run's deadline passes (Issue 059); live searches stop waiting and new ones aren't started. */
  signal?: AbortSignal;
};

const DEFAULT_MAX_SERPAPI_CALLS = 12;

export function newRunContext(runId: string = randomUUID()): RunContext {
  const max = Number(process.env.SERPAPI_MAX_CALLS_PER_RUN);
  return {
    runId,
    results: new Map(),
    serpapiCalls: 0,
    maxSerpapiCalls: Number.isInteger(max) && max > 0 ? max : DEFAULT_MAX_SERPAPI_CALLS,
  };
}
