import { createHash } from "node:crypto";
import { storageFor } from "@/mcp-server/lib/storage";

/**
 * Wrong access-code guesses, counted per IP address for 15 minutes, so the code can't be guessed by trying many. The
 * address is stored only as a hash. Kept apart from lib/access.ts so proxy.ts doesn't load the storage code.
 */
export const MAX_WRONG_GUESSES = 5;
export const GUESS_WINDOW_SECONDS = 15 * 60;

/** The client's address as the host reports it (Vercel sets x-forwarded-for), or "unknown". */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
}

const keyFor = (ip: string) => `access-guess-${createHash("sha256").update(ip).digest("hex").slice(0, 32)}`;

/** True when this address has used up its wrong guesses for now. */
export async function tooManyGuesses(ip: string): Promise<boolean> {
  return ((await storageFor("counters").get<number>(keyFor(ip))) ?? 0) >= MAX_WRONG_GUESSES;
}

/** Counts one wrong guess and returns how many are left in this window. */
export async function recordWrongGuess(ip: string): Promise<number> {
  const count = await storageFor("counters").increment(keyFor(ip), GUESS_WINDOW_SECONDS);
  return Math.max(0, MAX_WRONG_GUESSES - count);
}
