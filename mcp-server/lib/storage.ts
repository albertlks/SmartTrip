import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./data";
import { projectRoot } from "./projectRoot";
import { writeFileAtomic } from "./writeAtomic";

/**
 * The one storage interface behind the SerpApi cache, the monthly usage counter and the saved runs (Issue 058), so
 * the deployed site can swap the local files for shared storage (Redis, Issue 063) without touching their callers.
 *
 * - get: the value, or null when it is missing or expired.
 * - set: stores a JSON value, optionally expiring after ttlSeconds.
 * - increment: adds `by` (default 1) and returns the new count, atomically; ttlSeconds applies when the counter is
 *   created.
 * - delete: removes a key (no error if it is missing).
 *
 * Keys are short names of letters, digits, dots, dashes and underscores, so a key can never name a path outside its
 * area. Values must survive JSON: a stored value is a copy, never the caller's object.
 */
export type Storage = {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  increment(key: string, ttlSeconds?: number, by?: number): Promise<number>;
  delete(key: string): Promise<void>;
};

/** The separate areas of storage: each is a folder locally, and will be a key prefix in Redis. */
export type StorageArea = "cache" | "runs" | "counters";

const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export class StorageError extends Error {}

function checkKey(key: string): void {
  if (!KEY.test(key)) throw new StorageError(`Invalid storage key "${key}".`);
}

/** Counters only go up, by whole amounts (Redis INCRBY takes integers). */
function checkAmount(by: number): void {
  if (!Number.isInteger(by) || by < 0) throw new StorageError(`Can't increment by ${by}.`);
}

/** How a value is kept with its expiry. Files without this marker are read as values that never expire. */
type Envelope = { $storage: 1; expiresAt: number | null; value: unknown };

const isEnvelope = (x: unknown): x is Envelope =>
  typeof x === "object" && x !== null && (x as Envelope).$storage === 1 && "value" in x;

const expiresAt = (now: number, ttlSeconds?: number) => (ttlSeconds && ttlSeconds > 0 ? now + ttlSeconds * 1000 : null);

// Increments of one counter file wait for each other, across every fileStorage of this process (storageFor makes a
// new one per call). Each link catches its own error so one failure can't block every later increment.
const chains = new Map<string, Promise<unknown>>();

/**
 * One JSON file per key in a folder. The folder is resolved on every call, so tests can point it elsewhere with an
 * environment variable. Writes are atomic (a reader sees the old file or the new one). Increments are serialized
 * within this process only: two processes sharing a folder could lose a count, which is fine for local development
 * and is why the deployed site needs Redis.
 */
export function fileStorage(dir: () => string, now: () => number = Date.now): Storage {
  const fileOf = (key: string) => {
    checkKey(key);
    return path.join(dir(), `${key}.json`);
  };

  async function readEnvelope(key: string): Promise<Envelope | null> {
    const file = fileOf(key);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
    // Files written before Issue 058 hold the bare value.
    return isEnvelope(parsed) ? parsed : { $storage: 1, expiresAt: null, value: parsed };
  }

  async function write(key: string, envelope: Envelope): Promise<void> {
    const file = fileOf(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, JSON.stringify(envelope));
  }

  const live = (e: Envelope | null) => (e && (e.expiresAt === null || now() < e.expiresAt) ? e : null);

  return {
    async get<T>(key: string) {
      const envelope = live(await readEnvelope(key));
      return envelope ? (envelope.value as T) : null;
    },
    async set(key, value, ttlSeconds) {
      await write(key, { $storage: 1, expiresAt: expiresAt(now(), ttlSeconds), value });
    },
    increment(key, ttlSeconds, by = 1) {
      checkAmount(by);
      const file = fileOf(key);
      const next = (chains.get(file) ?? Promise.resolve())
        .catch(() => {})
        .then(async () => {
          const current = live(await readEnvelope(key));
          const count = (typeof current?.value === "number" ? current.value : 0) + by;
          await write(key, { $storage: 1, expiresAt: current ? current.expiresAt : expiresAt(now(), ttlSeconds), value: count });
          return count;
        });
      chains.set(file, next);
      const done = () => {
        if (chains.get(file) === next) chains.delete(file);
      };
      next.then(done, done);
      return next;
    },
    async delete(key) {
      await rm(fileOf(key), { force: true });
    },
  };
}

/** Values in a Map, for tests and for a process that keeps nothing between restarts. */
export function memoryStorage(now: () => number = Date.now): Storage {
  const entries = new Map<string, { json: string; expiresAt: number | null }>();
  const live = (key: string) => {
    checkKey(key);
    const entry = entries.get(key);
    if (entry && entry.expiresAt !== null && now() >= entry.expiresAt) {
      entries.delete(key);
      return null;
    }
    return entry ?? null;
  };
  return {
    async get<T>(key: string) {
      const entry = live(key);
      return entry ? (JSON.parse(entry.json) as T) : null;
    },
    async set(key, value, ttlSeconds) {
      checkKey(key);
      entries.set(key, { json: JSON.stringify(value), expiresAt: expiresAt(now(), ttlSeconds) });
    },
    async increment(key, ttlSeconds, by = 1) {
      checkAmount(by);
      const entry = live(key);
      const current = entry ? (JSON.parse(entry.json) as unknown) : 0;
      const count = (typeof current === "number" ? current : 0) + by;
      entries.set(key, { json: JSON.stringify(count), expiresAt: entry ? entry.expiresAt : expiresAt(now(), ttlSeconds) });
      return count;
    },
    async delete(key) {
      checkKey(key);
      entries.delete(key);
    },
  };
}

/** Local folders, each overridable for tests: SMARTTRIP_CACHE_DIR, SMARTTRIP_RUNS_DIR and SMARTTRIP_COUNTERS_DIR. */
const FOLDERS: Record<StorageArea, () => string> = {
  cache: () => process.env.SMARTTRIP_CACHE_DIR ?? path.join(DATA_DIR, "cache"),
  runs: () => process.env.SMARTTRIP_RUNS_DIR ?? path.join(projectRoot(), "data/runs"),
  // Short-lived counters for limits: wrong access-code guesses (Issue 060), and the caps of Issue 061.
  counters: () => process.env.SMARTTRIP_COUNTERS_DIR ?? path.join(projectRoot(), "data/counters"),
};

const memoryAreas = new Map<StorageArea, Storage>();

/**
 * The storage for an area, chosen by SMARTTRIP_STORAGE: "file" (the default: data/cache and data/runs) or "memory"
 * (nothing survives a restart). Redis is added in Issue 063.
 */
export function storageFor(area: StorageArea): Storage {
  const kind = (process.env.SMARTTRIP_STORAGE ?? "file").trim().toLowerCase();
  if (kind === "memory") {
    if (!memoryAreas.has(area)) memoryAreas.set(area, memoryStorage());
    return memoryAreas.get(area)!;
  }
  if (kind !== "file") throw new StorageError(`SMARTTRIP_STORAGE must be "file" or "memory", not "${kind}".`);
  return fileStorage(FOLDERS[area]);
}
