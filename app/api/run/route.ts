import { prepareRun, RunInputError, runStream } from "@/agent/runService";
import { requireAccess } from "@/lib/access";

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
  try {
    const prepared = await prepareRun(body);
    return new Response(runStream(prepared), {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof RunInputError) return Response.json({ error: err.message }, { status: 400 });
    throw err;
  }
}
