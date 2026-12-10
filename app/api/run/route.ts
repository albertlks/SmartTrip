import { reserveRun } from "@/agent/runCaps";
import { prepareRun, RunInputError, runStream } from "@/agent/runService";
import { accessOf, requireAccess } from "@/lib/access";
import { clientIp } from "@/lib/accessAttempts";

const NO_STORE = { "Cache-Control": "no-store" };

// The longest a run may take on the host. Must be a plain number for Next.js; it equals RUN_ROUTE_MAX_SECONDS in
// mcp-server/lib/limits.ts, which keeps AGENT_DEADLINE_SECONDS 30 seconds under it (a test checks they match).
export const maxDuration = 180;

/** Starts a run: body { message, parentRunId? }. Streams newline-delimited JSON progress, then the run's status. */
export async function POST(request: Request) {
  // Checked here too, not only in proxy.ts: this is the request that spends tokens and searches.
  const denied = requireAccess(request);
  if (denied) return denied;
  // JSON only: a form on another site can't send this type without a CORS preflight, which it can't pass.
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json({ error: "Send JSON like { \"message\": \"...\" }." }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send JSON like { \"message\": \"...\" }." }, { status: 400 });
  }
  let prepared: Awaited<ReturnType<typeof prepareRun>>;
  try {
    prepared = await prepareRun(body);
  } catch (err) {
    if (err instanceof RunInputError) return Response.json({ error: err.message }, { status: 400 });
    throw err;
  }

  // The caps come after the cheap input checks, so a mistyped request doesn't use up a search (Issue 061).
  const access = accessOf(request.headers.get("cookie"));
  let caps: Awaited<ReturnType<typeof reserveRun>>;
  try {
    caps = await reserveRun({ ip: clientIp(request), sessionId: access.state === "unlocked" ? access.session.sid : undefined });
  } catch (err) {
    // The caps guard the spending, so when they can't be counted, nothing is spent.
    console.error(`[caps] could not check the caps: ${err instanceof Error ? err.message : String(err)}`);
    return Response.json({ error: "Live search is unavailable right now. Saved searches are still open; please try again later." }, { status: 503, headers: NO_STORE });
  }
  if (!caps.ok) return Response.json({ error: caps.message, limit: caps.cap }, { status: 429, headers: NO_STORE });

  return new Response(runStream(prepared), {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
