import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// This file's folder is two below the project. import.meta.url, not import.meta.dirname: a Next.js server bundle has no
// dirname, but its url is this source file's path, resolved at run time from wherever the build was put.
const fromSource = import.meta.url ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..") : "";

/** The file that marks the project folder: every search needs it, and next.config.ts ships it with the server. */
export const ROOT_MARKER = "data/ideas.json";

/** The places tried, in order: SMARTTRIP_ROOT, this source file's project, then the folder the server was started from. */
export function rootCandidates(): string[] {
  const fromEnv = process.env.SMARTTRIP_ROOT?.trim();
  return [...new Set([fromEnv ? path.resolve(fromEnv) : "", fromSource, process.cwd()].filter(Boolean))];
}

/**
 * The SmartTrip project folder, where data/, skills/ and mcp-server/prompts/ live. Throws a clear error naming the
 * places tried when none has data/ideas.json, instead of a confusing file-not-found later in a search.
 */
export function projectRoot(): string {
  const candidates = rootCandidates();
  const root = candidates.find((dir) => existsSync(path.join(dir, ROOT_MARKER)));
  if (!root) {
    throw new Error(
      `SmartTrip can't find its data files: no ${ROOT_MARKER} in ${candidates.join(", ")}. ` +
        "Set SMARTTRIP_ROOT to the project folder.",
    );
  }
  return root;
}
