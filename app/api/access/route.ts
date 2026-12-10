import { NextResponse } from "next/server";
import { ACCESS_COOKIE, accessConfig, accessOf, codeMatches, createSession, LIVE_OFF_MESSAGE, SESSION_DAYS } from "@/lib/access";
import { clientIp, recordWrongGuess, tooManyGuesses } from "@/lib/accessAttempts";

const NO_STORE = { "Cache-Control": "no-store" };

/** Whether this browser needs a code for live search: { state: "open" | "unlocked" | "locked" | "off" }. */
export async function GET(request: Request) {
  return Response.json({ state: accessOf(request.headers.get("cookie")).state }, { headers: NO_STORE });
}

/** Checks a code ({ code }) and, when it is right, sets the signed session cookie for SESSION_DAYS days. */
export async function POST(request: Request) {
  const config = accessConfig();
  if (config.mode === "open") return Response.json({ state: "open" }, { headers: NO_STORE });
  if (config.mode === "off") return Response.json({ error: LIVE_OFF_MESSAGE, state: "off" }, { status: 403, headers: NO_STORE });
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json({ error: 'Send JSON like { "code": "..." }.' }, { status: 415, headers: NO_STORE });
  }
  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const typed = typeof body?.code === "string" ? body.code.slice(0, 200) : "";
  if (!typed.trim()) return Response.json({ error: "Type the access code first." }, { status: 400, headers: NO_STORE });

  const ip = clientIp(request);
  const busy = { error: "Too many wrong codes. Wait 15 minutes, then try again." };
  try {
    if (await tooManyGuesses(ip)) return Response.json(busy, { status: 429, headers: NO_STORE });
    if (!codeMatches(typed, config.code)) {
      const left = await recordWrongGuess(ip);
      if (left === 0) return Response.json(busy, { status: 429, headers: NO_STORE });
      return Response.json({ error: `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.` }, { status: 401, headers: NO_STORE });
    }
  } catch (err) {
    // Wrong guesses can't be counted, so no code is checked: guessing stays limited even when storage is down.
    console.error(`[access] could not count guesses: ${err instanceof Error ? err.message : String(err)}`);
    return Response.json({ error: "Codes can't be checked right now. Please try again in a few minutes." }, { status: 503, headers: NO_STORE });
  }

  const { value } = createSession(config);
  const response = NextResponse.json({ state: "unlocked" }, { headers: NO_STORE });
  response.cookies.set(ACCESS_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
  return response;
}

/** Signs this browser out of live search. */
export async function DELETE() {
  const response = NextResponse.json({ state: accessConfig().mode === "open" ? "open" : "locked" }, { headers: NO_STORE });
  response.cookies.set(ACCESS_COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
