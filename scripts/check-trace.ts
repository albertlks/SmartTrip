/**
 * Checks a production build's file traces, the lists of files each server route ships with (Issue 062).
 * Fails when a private file would be deployed (local cache, saved runs, counters, eval output, raw captures, env
 * files), when docs, scripts or tests are traced in, or when the run route is missing a data file it reads at run time.
 *
 * Usage: npm run build && npm run check:trace
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PRIVATE_DATA, SHIPPED_DATA } from "../next.config";

const root = path.resolve(import.meta.dirname, "..");
const serverDir = path.join(root, ".next/server");

if (!existsSync(serverDir)) {
  console.error("No build found in .next/. Run npm run build first.");
  process.exit(1);
}

/** Every *.nft.json under .next/server. */
function traceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return traceFiles(full);
    return entry.name.endsWith(".nft.json") ? [full] : [];
  });
}

/** The files one trace ships, relative to the project folder, with forward slashes. */
function shipped(trace: string): string[] {
  const { files } = JSON.parse(readFileSync(trace, "utf8")) as { files: string[] };
  return files.map((f) => path.relative(root, path.resolve(path.dirname(trace), f)).split(path.sep).join("/"));
}

// "./data/cache/**/*" -> "data/cache/"; "./.env*" -> a name starting with ".env".
const privateFolders = PRIVATE_DATA.filter((p) => p.endsWith("/**/*")).map((p) => p.slice(2, -"**/*".length));
const isPrivate = (file: string) =>
  privateFolders.some((folder) => file.startsWith(folder)) || (!file.startsWith("node_modules/") && path.basename(file).startsWith(".env"));
/**
 * Not secret, but never needed at run time: a sign the build traced the whole project. (package.json,
 * package-lock.json and tsconfig.json are allowed: the build adds them to routes that use storage, and they are public.)
 */
const isStray = (file: string) =>
  !file.startsWith("node_modules/") && (/^(docs|md|scripts)\//.test(file) || /(^|\/)test-[^/]+\.ts$/.test(file) || file.endsWith(".tsbuildinfo"));

const traces = traceFiles(serverDir);
let failures = 0;
const fail = (message: string) => {
  failures++;
  console.error(`FAIL ${message}`);
};

for (const trace of traces) {
  const leaked = shipped(trace).filter(isPrivate);
  if (leaked.length > 0) {
    fail(`${path.relative(root, trace)} ships ${leaked.length} private file(s), e.g. ${leaked.slice(0, 3).join(", ")}`);
  }
  const stray = shipped(trace).filter(isStray);
  if (stray.length > 0) {
    fail(`${path.relative(root, trace)} ships ${stray.length} file(s) it never reads, e.g. ${stray.slice(0, 3).join(", ")}`);
  }
}

// The run route reads every data file, so it must ship them all.
const runTrace = traces.find((t) => t.endsWith(path.join("app", "api", "run", "route.js.nft.json")));
if (!runTrace) {
  fail("no trace for app/api/run/route.js");
} else {
  const files = new Set(shipped(runTrace));
  const has = (prefix: string) => [...files].some((f) => f.startsWith(prefix));
  for (const pattern of SHIPPED_DATA) {
    const wanted = pattern.slice(2).replace("/**/*", "/");
    if (!has(wanted)) fail(`the run route doesn't ship ${pattern}`);
  }
  for (const skill of readdirSync(path.join(root, "skills"))) {
    if (existsSync(path.join(root, "skills", skill, "SKILL.md")) && !files.has(`skills/${skill}/SKILL.md`)) {
      fail(`the run route doesn't ship skills/${skill}/SKILL.md`);
    }
  }
}

if (failures > 0) {
  console.error(`\n${failures} problem(s) in ${traces.length} traces.`);
  process.exit(1);
}
console.log(`OK: ${traces.length} traces, no private or stray files, and the run route ships every data file.`);
