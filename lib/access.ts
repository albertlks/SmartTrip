import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * The access code for live searches (Issue 060). Starting a search or a refine and fetching return flights spend model
 * tokens and SerpApi searches, so they need a signed session cookie, which a correct code sets. Saved searches stay
 * public. Used by proxy.ts and again by each locked route (the Next.js docs call Proxy an optimistic check, not the
 * only gate), so it imports nothing heavier than node:crypto.
 *
 * - SMARTTRIP_ACCESS_CODE: the shared code. Unset in development, nothing is locked; unset in production, live search
 *   is off, so a missing setting can never leave a deployed site open.
 * - SMARTTRIP_SESSION_SECRET: at least 32 characters, signs the cookie. The signing key also depends on the code, so
 *   changing the code signs every browser out.
 */

export const ACCESS_COOKIE = "smarttrip_access";
export const SESSION_DAYS = 7;
const MIN_SECRET_LENGTH = 32;

/** open: nothing is locked (development without a code); off: live search is off; locked: a code is required. */
export type AccessConfig = { mode: "open" } | { mode: "off"; reason: string } | { mode: "locked"; code: string; secret: string };

export function accessConfig(env: NodeJS.ProcessEnv = process.env): AccessConfig {
  const code = env.SMARTTRIP_ACCESS_CODE?.trim();
  if (!code) {
    return env.NODE_ENV === "production" ? { mode: "off", reason: "SMARTTRIP_ACCESS_CODE is not set" } : { mode: "open" };
  }
  const secret = env.SMARTTRIP_SESSION_SECRET?.trim() ?? "";
  if (secret.length < MIN_SECRET_LENGTH) {
    return { mode: "off", reason: `SMARTTRIP_SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters` };
  }
  return { mode: "locked", code, secret };
}

/** A session: its random id (for per-session caps, Issue 061) and when it expires (ms). */
export type Session = { sid: string; exp: number };

const signingKey = (config: { code: string; secret: string }) => createHmac("sha256", config.secret).update(`smarttrip-access:${config.code}`).digest();
const sign = (payload: string, key: Buffer) => createHmac("sha256", key).update(payload).digest("base64url");

/** The cookie value for a new session: base64url(JSON) + "." + its HMAC. */
export function createSession(config: { code: string; secret: string }, now = Date.now()): { value: string; session: Session } {
  const session: Session = { sid: randomUUID(), exp: now + SESSION_DAYS * 24 * 60 * 60 * 1000 };
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  return { value: `${payload}.${sign(payload, signingKey(config))}`, session };
}

/** The session a cookie value holds, or null if it is malformed, signed with another key, or expired. */
export function verifySession(value: string | undefined, config: { code: string; secret: string }, now = Date.now()): Session | null {
  if (!value) return null;
  const [payload, signature, extra] = value.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(payload, signingKey(config)));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<Session>;
    if (typeof session.sid !== "string" || typeof session.exp !== "number" || session.exp <= now) return null;
    return { sid: session.sid, exp: session.exp };
  } catch {
    return null;
  }
}

/** Compares a typed code with the real one in constant time (both hashed first, so their lengths don't leak). */
export function codeMatches(typed: string, code: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s.trim()).digest();
  return timingSafeEqual(digest(typed), digest(code));
}

/** One cookie's value from a Cookie header, or undefined. */
export function cookieFrom(header: string | null, name = ACCESS_COOKIE): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(part.slice(at + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** What a browser may do: open (no code needed), unlocked (a valid session), locked, or off. */
export type AccessState = { state: "open" } | { state: "unlocked"; session: Session } | { state: "locked" } | { state: "off" };

export function accessOf(cookieHeader: string | null, config = accessConfig(), now = Date.now()): AccessState {
  return accessOfSession(cookieFrom(cookieHeader), config, now);
}

/** The same, from the session cookie's value (as a server component reads it with cookies()). */
export function accessOfSession(value: string | undefined, config = accessConfig(), now = Date.now()): AccessState {
  if (config.mode === "open") return { state: "open" };
  if (config.mode === "off") return { state: "off" };
  const session = verifySession(value, config, now);
  return session ? { state: "unlocked", session } : { state: "locked" };
}

export const ACCESS_REQUIRED_MESSAGE = "Live search needs an access code. Saved searches stay open to everyone.";
export const LIVE_OFF_MESSAGE = "Live search is off on this site. Saved searches stay open to everyone.";

/**
 * null when the request may go ahead; otherwise the 401 to send. The body's access field ("required" or "off") lets
 * the page show the code form instead of a plain error.
 */
export function requireAccess(request: Request, config = accessConfig()): Response | null {
  const access = accessOf(request.headers.get("cookie"), config);
  if (access.state === "open" || access.state === "unlocked") return null;
  if (access.state === "off" && config.mode === "off") console.error(`[access] live search is off: ${config.reason}`);
  return Response.json(
    access.state === "off" ? { error: LIVE_OFF_MESSAGE, access: "off" } : { error: ACCESS_REQUIRED_MESSAGE, access: "required" },
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );
}
