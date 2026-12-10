// Run with: npx tsx mcp-server/test-storage.ts
// No API calls: the storage interface (Issue 058). The same contract runs against the file and memory stores, with a
// clock the test controls; then the file store's own concerns (old files, temporary files, folders) and storageFor.
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileStorage, memoryStorage, storageFor, type Storage } from "./lib/storage";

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

const dir = await mkdtemp(path.join(tmpdir(), "smarttrip-storage-"));
await contract("file", fileStorage(() => dir, now));
await contract("memory", memoryStorage(now));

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
process.env.SMARTTRIP_STORAGE = "redis";
check("storageFor: an unknown kind is a clear error", /SMARTTRIP_STORAGE must be "file" or "memory", not "redis"/.test(await errorOf(async () => storageFor("runs"))));
for (const [k, v] of Object.entries({ SMARTTRIP_STORAGE: saved.kind, SMARTTRIP_CACHE_DIR: saved.cache, SMARTTRIP_RUNS_DIR: saved.runs })) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll storage checks passed");
process.exit(failures ? 1 : 0);
