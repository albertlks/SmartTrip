// Run with: npx tsx mcp-server/test-storage.ts
// No API calls: the storage interface (Issue 058). The same contract runs against the file, memory and Redis stores
// (Redis through a fake Upstash REST endpoint, Issue 063), with a clock the test controls; then each store's own
// concerns and storageFor.
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileStorage, memoryStorage, redisStorage, storageFor, storageKind, type Storage } from "./lib/storage";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}
const same = (name: string, actual: unknown, expected: unknown) =>
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
const errorOf = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
};

let clock = 1_000_000;
const now = () => clock;

async function contract(kind: string, store: Storage) {
  same(`${kind}: a missing key reads as null`, await store.get("nothing-here"), null);

  const value = { trips: [{ id: "t1", total: 1081 }], note: "ünïcode ok" };
  await store.set("run-1", value);
  same(`${kind}: set then get returns the value`, await store.get("run-1"), value);
  value.note = "changed after saving";
  same(`${kind}: the stored value is a copy`, (await store.get<typeof value>("run-1"))?.note, "ünïcode ok");

  await store.set("short", "soon gone", 60);
  clock += 59_000;
  same(`${kind}: a value is there until its expiry`, await store.get("short"), "soon gone");
  clock += 1_000;
  same(`${kind}: and gone at its expiry`, await store.get("short"), null);
  clock += 10 * 365 * 24 * 60 * 60 * 1000;
  same(`${kind}: a value without an expiry stays`, (await store.get<typeof value>("run-1"))?.trips[0].total, 1081);

  await store.set("run-1", "replaced");
  same(`${kind}: set replaces`, await store.get("run-1"), "replaced");
  await store.delete("run-1");
  await store.delete("run-1");
  same(`${kind}: delete removes, and deleting twice is fine`, await store.get("run-1"), null);

  same(`${kind}: increment starts at 1`, await store.increment("count-a", 60), 1);
  const counts = await Promise.all(Array.from({ length: 25 }, () => store.increment("count-a", 60)));
  same(`${kind}: 25 increments at once lose nothing`, [Math.max(...counts), new Set(counts).size, await store.get("count-a")], [26, 25, 26]);
  clock += 30_000;
  await store.increment("count-a", 60);
  clock += 30_000;
  same(`${kind}: a counter's expiry is set when it is created, not moved by each increment`, await store.get("count-a"), null);
  same(`${kind}: an expired counter starts over`, await store.increment("count-a", 60), 1);

  same(`${kind}: increment adds an amount (tokens), and by 0 just reads`, [await store.increment("tokens", 60, 1200), await store.increment("tokens", 60, 34), await store.increment("tokens", 60, 0)], [1200, 1234, 1234]);
  for (const by of [-1, 1.5]) {
    check(`${kind}: incrementing by ${by} is refused`, /Can't increment by/.test(await errorOf(() => store.increment("tokens", 60, by))));
  }

  for (const bad of ["../escape", "a/b", "", ".hidden", "x".repeat(201)]) {
    check(`${kind}: the key ${JSON.stringify(bad.slice(0, 12))} is refused`, /Invalid storage key/.test(await errorOf(() => store.get(bad))));
  }
}

/**
 * A stand-in for Upstash's REST endpoint: one command per POST as a JSON array, answering { result } or { error }.
 * It knows the commands the Redis store sends, and runs the increment script's logic on the test's clock.
 */
function fakeUpstash(token: string) {
  const data = new Map<string, { value: string; expiresAt: number | null }>();
  const sent: string[][] = [];
  const live = (key: string) => {
    const entry = data.get(key);
    if (entry && entry.expiresAt !== null && now() >= entry.expiresAt) {
      data.delete(key);
      return null;
    }
    return entry ?? null;
  };
  const answer = (body: unknown, status = 200) => Response.json(body, { status });
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    if ((init?.headers as Record<string, string>)?.Authorization !== `Bearer ${token}`) return answer({ error: "Unauthorized" }, 401);
    const args = JSON.parse(String(init?.body)) as string[];
    sent.push(args);
    switch (args[0]) {
      case "GET":
        return answer({ result: live(args[1])?.value ?? null });
      case "SET":
        data.set(args[1], { value: args[2], expiresAt: args[3] === "EX" ? now() + Number(args[4]) * 1000 : null });
        return answer({ result: "OK" });
      case "DEL":
        return answer({ result: data.delete(args[1]) ? 1 : 0 });
      case "EVAL": {
        const [, , , key, by, ttl] = args;
        const current = live(key);
        if (current && !/^-?\d+$/.test(current.value)) return answer({ error: "ERR value is not an integer or out of range" }, 400);
        const count = (current ? Number(current.value) : 0) + Number(by);
        const expires = current?.expiresAt ?? (Number(ttl) > 0 ? now() + Number(ttl) * 1000 : null);
        data.set(key, { value: String(count), expiresAt: expires });
        return answer({ result: count });
      }
      default:
        return answer({ error: `ERR unknown command '${args[0]}'` }, 400);
    }
  }) as typeof fetch;
  return { data, sent, fetch: fetchImpl };
}

const dir = await mkdtemp(path.join(tmpdir(), "smarttrip-storage-"));
await contract("file", fileStorage(() => dir, now));
await contract("memory", memoryStorage(now));
const upstash = fakeUpstash("secret-token-123");
await contract("redis", redisStorage("cache", { url: "https://fake.upstash.io/", token: "secret-token-123", fetch: upstash.fetch }));

// ---- the Redis store ----
const redis = (area: "cache" | "runs" | "counters", extra: Partial<Parameters<typeof redisStorage>[1]> = {}) =>
  redisStorage(area, { url: "https://fake.upstash.io", token: "secret-token-123", fetch: upstash.fetch, ...extra });
await redis("runs").set("r1", { a: 1 });
await redis("runs", { prefix: "preview:" }).set("r1", { a: 2 });
same("redis: keys are smarttrip:<area>:<key>, and a prefix keeps setups apart", [upstash.data.get("smarttrip:runs:r1")?.value, upstash.data.get("preview:runs:r1")?.value], ['{"a":1}', '{"a":2}']);
same("redis: the areas don't share keys", [await redis("runs").get("r1"), await redis("cache").get("r1")], [{ a: 1 }, null]);
await redis("cache").set("ttl", 1, 90);
same("redis: an expiry is sent as SET ... EX seconds", upstash.sent.at(-1), ["SET", "smarttrip:cache:ttl", "1", "EX", "90"]);
await redis("counters").increment("c", 60);
same("redis: an increment is one EVAL (count and expiry in one step)", [upstash.sent.at(-1)?.[0], upstash.sent.at(-1)?.slice(3)], ["EVAL", ["smarttrip:counters:c", "1", "60"]]);
upstash.data.set("smarttrip:cache:not-json", { value: "{oops", expiresAt: null });
check("redis: a value that isn't JSON is an error, not a silent miss", /is not JSON/.test(await errorOf(() => redis("cache").get("not-json"))));
await redis("cache").set("words", "hello");
check("redis: incrementing a non-number is an error from Redis", /Redis EVAL failed \(400\): ERR value is not an integer/.test(await errorOf(() => redis("cache").increment("words"))));

const wrongToken = await errorOf(() => redisStorage("cache", { url: "https://fake.upstash.io", token: "wrong-token", fetch: upstash.fetch }).get("k"));
check("redis: a refused token is a clear error that doesn't show the token", /refused the token \(401\)/.test(wrongToken) && !wrongToken.includes("wrong-token"), wrongToken);
const leaky = (async () => {
  throw new TypeError("fetch failed for https://fake.upstash.io?_token=secret-token-123");
}) as typeof fetch;
const unreachable = await errorOf(() => redis("cache", { fetch: leaky }).get("k"));
check("redis: an unreachable server is a clear error with the token removed", /Could not reach Redis/.test(unreachable) && !unreachable.includes("secret-token-123"), unreachable);
const hangs = ((_url: string | URL | Request, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as typeof fetch;
// AbortSignal.timeout's timer doesn't keep Node running (a real request's socket does), so hold the process open.
const keepAlive = setTimeout(() => {}, 5000);
const slow = await errorOf(() => redis("cache", { fetch: hangs, timeoutMs: 50 }).get("k"));
clearTimeout(keepAlive);
check("redis: a request that hangs gives up after its time limit", /didn't answer within 0.05 seconds/.test(slow), slow);
const html = (async () => new Response("<html>bad gateway</html>", { status: 502 })) as typeof fetch;
check("redis: an answer that isn't JSON is a clear error", /Redis GET failed \(502\): no readable answer/.test(await errorOf(() => redis("cache", { fetch: html }).get("k"))));

// ---- the file store ----
const files = fileStorage(() => dir, now);
await writeFile(path.join(dir, "legacy-run.json"), JSON.stringify({ runId: "old", status: "done" }));
same("file: a file written before Issue 058 (a bare value) still reads, and never expires", await files.get("legacy-run"), { runId: "old", status: "done" });
await files.set("on-disk", { a: 1 }, 60);
const onDisk = JSON.parse(await readFile(path.join(dir, "on-disk.json"), "utf8"));
same("file: one readable JSON file per key, with its expiry", [onDisk.$storage, onDisk.expiresAt, onDisk.value], [1, clock + 60_000, { a: 1 }]);
check("file: writes leave no temporary files", (await readdir(dir)).every((f) => !f.endsWith(".tmp")));
const nested = path.join(dir, "made", "on", "demand");
await fileStorage(() => nested, now).set("x", 1);
same("file: the folder is created on the first write", await readdir(nested), ["x.json"]);
await writeFile(path.join(dir, "broken.json"), "{ not json");
check("file: a corrupt file is an error, not a silent miss", (await errorOf(() => files.get("broken"))) !== "");
// Two stores on the same folder (storageFor makes one per call) still share the increment queue.
const [one, two] = [fileStorage(() => dir, now), fileStorage(() => dir, now)];
await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? one : two).increment("shared-count")));
same("file: increments through two stores on one folder lose nothing", await files.get("shared-count"), 10);

// ---- storageFor ----
const saved = { kind: process.env.SMARTTRIP_STORAGE, cache: process.env.SMARTTRIP_CACHE_DIR, runs: process.env.SMARTTRIP_RUNS_DIR };
process.env.SMARTTRIP_CACHE_DIR = path.join(dir, "cache-area");
process.env.SMARTTRIP_RUNS_DIR = path.join(dir, "runs-area");
delete process.env.SMARTTRIP_STORAGE;
await storageFor("cache").set("k", "in cache");
await storageFor("runs").set("k", "in runs");
same("storageFor: file by default, one folder per area", [await readdir(path.join(dir, "cache-area")), await readdir(path.join(dir, "runs-area"))], [["k.json"], ["k.json"]]);
same("storageFor: the areas don't share keys", [await storageFor("cache").get("k"), await storageFor("runs").get("k")], ["in cache", "in runs"]);
process.env.SMARTTRIP_STORAGE = "memory";
await storageFor("runs").set("m", 1);
same("storageFor: memory keeps values between calls, separately per area", [await storageFor("runs").get("m"), await storageFor("cache").get("m")], [1, null]);
process.env.SMARTTRIP_STORAGE = "postgres";
check("storageFor: an unknown kind is a clear error", /SMARTTRIP_STORAGE must be "file", "memory" or "redis", not "postgres"/.test(await errorOf(async () => storageFor("runs"))));

// Which kind is chosen when SMARTTRIP_STORAGE is unset. Redis credentials alone never switch a laptop to Redis.
const redisEnv = ["VERCEL", "KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"] as const;
const savedRedisEnv = Object.fromEntries(redisEnv.map((k) => [k, process.env[k]]));
const setEnv = (vars: Partial<Record<(typeof redisEnv)[number] | "SMARTTRIP_STORAGE", string>>) => {
  for (const k of [...redisEnv, "SMARTTRIP_STORAGE"]) delete process.env[k];
  Object.assign(process.env, vars);
};
const creds = { KV_REST_API_URL: "https://fake.upstash.io", KV_REST_API_TOKEN: "t" };
setEnv(creds);
same("storageKind: with Redis credentials but not on Vercel, files", storageKind(), "file");
setEnv({ ...creds, VERCEL: "1" });
same("storageKind: on Vercel with Redis credentials, Redis", storageKind(), "redis");
setEnv({ VERCEL: "1", UPSTASH_REDIS_REST_URL: "https://fake.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" });
same("storageKind: Upstash's own variable names work too", storageKind(), "redis");
const warnings: string[] = [];
const consoleError = console.error;
console.error = (...args: unknown[]) => void warnings.push(args.join(" "));
setEnv({ VERCEL: "1" });
const onVercelBare = storageKind();
console.error = consoleError;
check("storageKind: on Vercel without Redis, files, with a warning saying what to connect", onVercelBare === "file" && warnings.some((w) => /connect the Upstash database/.test(w)), warnings.join(" | "));
setEnv({ ...creds, SMARTTRIP_STORAGE: "redis" });
same("storageKind: SMARTTRIP_STORAGE=redis asks for Redis anywhere", storageKind(), "redis");
setEnv({ SMARTTRIP_STORAGE: "redis" });
check("storageFor: redis without credentials is a clear error naming the variables", /KV_REST_API_URL and KV_REST_API_TOKEN/.test(await errorOf(async () => storageFor("runs"))));
setEnv({ ...creds, KV_REST_API_URL: "", SMARTTRIP_STORAGE: "file" });
same("storageKind: SMARTTRIP_STORAGE=file keeps files even with credentials", storageKind(), "file");
for (const [k, v] of Object.entries(savedRedisEnv)) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}
for (const [k, v] of Object.entries({ SMARTTRIP_STORAGE: saved.kind, SMARTTRIP_CACHE_DIR: saved.cache, SMARTTRIP_RUNS_DIR: saved.runs })) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll storage checks passed");
process.exit(failures ? 1 : 0);
