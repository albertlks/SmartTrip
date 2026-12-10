/**
 * One round trip against the configured storage (Issue 063): a write, a read, counts (20 of them at once) and a
 * delete, under throwaway keys that expire within a minute even if the script stops halfway. Prints which kind of
 * storage it used, never a URL or token. The first check after a deploy (066, 067).
 *
 * Usage: npm run storage:check            (the storage the app would use here: SMARTTRIP_STORAGE, else files)
 *        npm run storage:check -- --redis (Redis, with the credentials from .env.local or the environment)
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import { config } from "dotenv";
import { projectRoot } from "../mcp-server/lib/projectRoot";
import { storageFor, storageKind } from "../mcp-server/lib/storage";

config({ path: [path.join(projectRoot(), ".env.local"), path.join(projectRoot(), ".env")], quiet: true });
if (process.argv.includes("--redis")) process.env.SMARTTRIP_STORAGE = "redis";

async function main() {
  const kind = storageKind();
  const store = storageFor("counters");
  const key = `storage-check-${randomBytes(6).toString("hex")}`;
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const start = performance.now();
    const result = await fn();
    console.log(`  ${name.padEnd(28)} ${Math.round(performance.now() - start)} ms`);
    return result;
  };

  console.log(`Storage: ${kind}${kind === "redis" ? " (Upstash REST)" : ""}`);
  const value = { checkedAt: new Date().toISOString() };
  await step("write (expires in 60 s)", () => store.set(key, value, 60));
  const read = await step("read it back", () => store.get<typeof value>(key));
  if (read?.checkedAt !== value.checkedAt) throw new Error(`read back ${JSON.stringify(read)}, expected ${JSON.stringify(value)}`);
  const first = await step("count", () => store.increment(`${key}-count`, 60));
  const second = await step("count again", () => store.increment(`${key}-count`, 60, 2));
  if (first !== 1 || second !== 3) throw new Error(`counted ${first} then ${second}, expected 1 then 3`);
  // What the caps rely on: counts made at the same moment are never lost or repeated.
  const counts = await step("20 counts at once", () => Promise.all(Array.from({ length: 20 }, () => store.increment(`${key}-race`, 60))));
  const sorted = [...counts].sort((a, b) => a - b).join(",");
  if (sorted !== Array.from({ length: 20 }, (_, i) => i + 1).join(",")) throw new Error(`20 counts at once gave ${sorted}`);
  await step("delete all three", () => Promise.all([store.delete(key), store.delete(`${key}-count`), store.delete(`${key}-race`)]));
  const gone = await store.get(key);
  if (gone !== null) throw new Error("the key was still there after delete");
  console.log("OK: write, read, count (20 at once too) and delete all worked.");
}

main().catch((err) => {
  console.error(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
