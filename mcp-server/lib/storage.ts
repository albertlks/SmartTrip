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
 * Three kinds: files (local development), memory (tests) and Redis (the deployed site, Issue 063); see storageKind.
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

/** The separate areas of storage: each is a folder locally, and a key prefix in Redis. */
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

/** Where a Redis store connects: an Upstash-compatible REST endpoint and its token. */
export type RedisConfig = {
  url: string;
  token: string;
  /** Put before every key, so two setups can share one database. Default "smarttrip:". */
  prefix?: string;
  /** For tests: a stand-in for the REST endpoint. */
  fetch?: typeof fetch;
  /** How long one request may take. Default 5 seconds. */
  timeoutMs?: number;
};

/**
 * Adds to a counter and, only when it has no expiry yet (a new counter), sets one: both in one step on the server, so
 * a crash between them can't leave a counter that never resets, and parallel requests on different servers can't
 * both slip under a cap.
 */
const INCREMENT_SCRIPT = `local n = redis.call('INCRBY', KEYS[1], ARGV[1])
if tonumber(ARGV[2]) > 0 and redis.call('TTL', KEYS[1]) == -1 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
return n`;

/**
 * Redis over Upstash's REST API (Issue 063): one HTTPS request per call, which suits serverless functions that can't
 * keep a connection open. Values are stored as JSON text; expiry is Redis's own. Errors never contain the token.
 */
export function redisStorage(area: StorageArea, config: RedisConfig): Storage {
  const { token } = config;
  const url = config.url.replace(/\/+$/, "");
  const prefix = `${config.prefix ?? "smarttrip:"}${area}:`;
  const doFetch = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 5000;
  const scrub = (text: string) => (token ? text.split(token).join("REDACTED") : text);
  const keyOf = (key: string) => {
    checkKey(key);
    return prefix + key;
  };

  async function command(args: (string | number)[]): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(args.map(String)),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new StorageError(timedOut ? `Redis didn't answer within ${timeoutMs / 1000} seconds.` : `Could not reach Redis (${scrub(err instanceof Error ? err.message : String(err))}).`);
    }
    const body = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
    if (res.status === 401) throw new StorageError("Redis refused the token (401). Check KV_REST_API_TOKEN.");
    if (!res.ok || !body || body.error !== undefined) {
      throw new StorageError(`Redis ${args[0]} failed (${res.status}): ${scrub(body?.error ?? "no readable answer")}`);
    }
    return body.result;
  }

  return {
    async get<T>(key: string) {
      const result = await command(["GET", keyOf(key)]);
      if (result === null || result === undefined) return null;
      if (typeof result !== "string") throw new StorageError(`Redis returned something other than text for "${key}".`);
      try {
        return JSON.parse(result) as T;
      } catch {
        throw new StorageError(`The value stored for "${key}" is not JSON.`);
      }
    },
    async set(key, value, ttlSeconds) {
      const json = JSON.stringify(value);
      await command(ttlSeconds && ttlSeconds > 0 ? ["SET", keyOf(key), json, "EX", Math.ceil(ttlSeconds)] : ["SET", keyOf(key), json]);
    },
    async increment(key, ttlSeconds, by = 1) {
      checkAmount(by);
      const ttl = ttlSeconds && ttlSeconds > 0 ? Math.ceil(ttlSeconds) : 0;
      const result = await command(["EVAL", INCREMENT_SCRIPT, 1, keyOf(key), by, ttl]);
      const count = Number(result);
      if (!Number.isInteger(count)) throw new StorageError(`Redis returned ${JSON.stringify(result)} for a count.`);
      return count;
    },
    async delete(key) {
      await command(["DEL", keyOf(key)]);
    },
  };
}

/**
 * Redis credentials from the environment: Vercel's names (KV_REST_API_URL, KV_REST_API_TOKEN, set when an Upstash
 * database is connected to the project) or Upstash's own (UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN).
 * Never the read-only token. Null when either half is missing.
 */
export function redisConfigFromEnv(): RedisConfig | null {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  const prefix = process.env.SMARTTRIP_REDIS_PREFIX?.trim();
  return { url, token, ...(prefix ? { prefix } : {}) };
}

/** Local folders, each overridable for tests: SMARTTRIP_CACHE_DIR, SMARTTRIP_RUNS_DIR and SMARTTRIP_COUNTERS_DIR. */
const FOLDERS: Record<StorageArea, () => string> = {
  cache: () => process.env.SMARTTRIP_CACHE_DIR ?? path.join(DATA_DIR, "cache"),
  runs: () => process.env.SMARTTRIP_RUNS_DIR ?? path.join(projectRoot(), "data/runs"),
  // Short-lived counters for limits: wrong access-code guesses (Issue 060), and the caps of Issue 061.
  counters: () => process.env.SMARTTRIP_COUNTERS_DIR ?? path.join(projectRoot(), "data/counters"),
};

export type StorageKind = "file" | "memory" | "redis";

/**
 * Which storage to use, from SMARTTRIP_STORAGE: "file", "memory" or "redis". Unset means Redis on Vercel when its
 * credentials are there, and files everywhere else, so a laptop with Redis credentials in .env.local still keeps
 * development and tests on local files unless SMARTTRIP_STORAGE=redis asks otherwise.
 */
let warnedNoRedis = false;

export function storageKind(): StorageKind {
  const kind = (process.env.SMARTTRIP_STORAGE ?? "").trim().toLowerCase();
  if (kind === "") {
    if (!process.env.VERCEL) return "file";
    if (redisConfigFromEnv()) return "redis";
    if (!warnedNoRedis) {
      warnedNoRedis = true;
      console.error("[storage] On Vercel without Redis: connect the Upstash database to the project (KV_REST_API_URL, KV_REST_API_TOKEN). Files can't be saved here, so live search stays refused.");
    }
    return "file";
  }
  if (kind === "file" || kind === "memory" || kind === "redis") return kind;
  throw new StorageError(`SMARTTRIP_STORAGE must be "file", "memory" or "redis", not "${kind}".`);
}

const memoryAreas = new Map<StorageArea, Storage>();

/** The storage for an area, of the kind storageKind chooses. */
export function storageFor(area: StorageArea): Storage {
  const kind = storageKind();
  if (kind === "memory") {
    if (!memoryAreas.has(area)) memoryAreas.set(area, memoryStorage());
    return memoryAreas.get(area)!;
  }
  if (kind === "redis") {
    const config = redisConfigFromEnv();
    if (!config) {
      throw new StorageError("SMARTTRIP_STORAGE is redis but KV_REST_API_URL and KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN) are not both set.");
    }
    return redisStorage(area, config);
  }
  return fileStorage(FOLDERS[area]);
}
