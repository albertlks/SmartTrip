import { randomUUID } from "node:crypto";
import type OpenAI from "openai";
import { maxConversationChars, maxConversationTurns } from "../mcp-server/lib/limits";
import { inProduction, PLANNER_UNAVAILABLE, RUN_FAILED } from "../mcp-server/lib/publicText";
import { todayIn, validTimeZone } from "../mcp-server/lib/today";
import { describeLlmError, llmProvider } from "./llm";
import { recordRunTokens } from "./runCaps";
import { runAgent, type AgentDeps, type AgentEvent } from "./runAgent";
import { getRun, saveRun, type SavedRun } from "./runStore";
import { isSnapshot } from "./snapshotStore";

export const MAX_MESSAGE_LENGTH = 1000;

/** One line of the POST /api/run stream (newline-delimited JSON). */
export type RunEvent =
  | { type: "run"; runId: string; parentRunId?: string }
  | { type: "tool_call"; step: number; name: string }
  | { type: "tool_result"; step: number; name: string; isError: boolean; ms: number }
  | { type: "done" | "stopped_early"; runId: string }
  | { type: "needs_input"; runId: string; question: string }
  | { type: "error"; runId: string; message: string };

/** Bad input from the browser; the route answers HTTP 400 with this message. */
export class RunInputError extends Error {}

/** timeZone: the visitor's, when the browser sent a real one; "today" for the run is computed in it. */
export type PreparedRun = { message: string; parent: SavedRun | null; timeZone?: string };

/** Checks the request body before any LLM call. Throws RunInputError with a readable message. */
export async function prepareRun(body: unknown): Promise<PreparedRun> {
  const { message, parentRunId, timeZone: sentZone } = (body ?? {}) as { message?: unknown; parentRunId?: unknown; timeZone?: unknown };
  // A missing or unknown time zone is not an error: the run falls back to SMARTTRIP_TIME_ZONE or the server's.
  const timeZone = validTimeZone(sentZone);
  if (typeof message !== "string" || !message.trim()) {
    throw new RunInputError("Type a trip request first, for example where from, where to, when, and your budget.");
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw new RunInputError(`Your request is ${message.length} characters; please keep it under ${MAX_MESSAGE_LENGTH}.`);
  }
  if (parentRunId === undefined || parentRunId === null) return { message: message.trim(), parent: null, timeZone };
  const parent = typeof parentRunId === "string" ? await getRun(parentRunId) : null;
  if (!parent) throw new RunInputError("The earlier search could not be found. Start a new search.");
  // A saved suggested trip keeps no conversation (Issue 064), so a change to one is a new live search for its
  // sentence plus the change (Issue 065). It still links back to the snapshot as its parent.
  if (isSnapshot(parent.runId)) return { message: fromSavedSearch(parent.message, message.trim()), parent, timeZone };
  checkConversationLength(parent);
  return { message: message.trim(), parent, timeZone };
}

/** The message for a change to a saved suggested trip: the search it showed, then what to change. */
export function fromSavedSearch(saved: string, change: string): string {
  return `${saved}\n\nChange from that search: ${change}`;
}

/** The user's own messages in a conversation, without SmartTrip's reminders to the model. */
const userTurns = (messages: SavedRun["messages"]) =>
  messages.filter((m) => m.role === "user" && !(typeof m.content === "string" && m.content.startsWith("(SmartTrip)"))).length;

/**
 * Every refine re-sends the whole conversation with each model call, so a long one gets slower and costlier each time
 * (review finding #9). Past the limits, the user starts a new search instead.
 */
function checkConversationLength(parent: SavedRun): void {
  const turns = maxConversationTurns();
  if (userTurns(parent.messages) + 1 > turns) {
    throw new RunInputError(`This search has been refined ${turns - 1} times, the most one search can take. Start a new search to keep going.`);
  }
  if (JSON.stringify(parent.messages).length > maxConversationChars()) {
    throw new RunInputError("This search's conversation is too long to continue. Start a new search to keep going.");
  }
}

/**
 * Runs the agent and streams its progress as newline-delimited JSON, ending with the run's status.
 * The run is saved when it finishes, including when it fails, so the results page can load it by id.
 */
export function runStream({ message, parent, timeZone }: PreparedRun, deps: AgentDeps = {}): ReadableStream<Uint8Array> {
  const runId = randomUUID();
  const encoder = new TextEncoder();
  const userMessage: OpenAI.Chat.ChatCompletionMessageParam = { role: "user", content: message };
  const messages = [...(parent?.messages ?? []), userMessage];

  return new ReadableStream({
    async start(controller) {
      let open = true;
      const send = (event: RunEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The browser went away; keep running so the run is still saved.
          open = false;
        }
      };
      const onEvent = (event: AgentEvent) => {
        if (event.type === "tool_call") send({ type: "tool_call", step: event.step, name: event.name });
        if (event.type === "tool_result") {
          const { step, name, isError, ms } = event.entry;
          send({ type: "tool_result", step, name, isError, ms });
        }
      };
      const base = { runId, parentRunId: parent?.runId, createdAt: new Date().toISOString(), message };

      send({ type: "run", runId, ...(parent ? { parentRunId: parent.runId } : {}) });
      try {
        const result = await runAgent(messages, onEvent, {
          ...deps,
          today: deps.today ?? todayIn(timeZone),
          priorResults: parent?.results ?? [],
        });
        // Counted against the day's token cap (Issue 061); a run that fails before finishing reports no usage.
        await recordRunTokens(result.usage.promptTokens + result.usage.completionTokens);
        await saveRun({
          ...base,
          status: result.status,
          ...(result.stopReason ? { stopReason: result.stopReason } : {}),
          request: result.request,
          trips: result.trips,
          answer: result.answer,
          revisions: result.revisions,
          trace: result.trace,
          usage: result.usage,
          messages: result.messages,
          results: result.results,
        });
        send(
          result.status === "needs_input"
            ? { type: "needs_input", runId, question: result.answer ?? "" }
            : { type: result.status, runId },
        );
      } catch (err) {
        const readable = describeLlmError(err, llmProvider());
        // Unknown errors go to the server log only; the browser gets a readable message, never a stack trace.
        if (!readable) console.error(`[run ${runId}]`, err);
        // On the deployed site the readable message is for the operator (key names, gateway budget): log it instead.
        else if (inProduction()) console.error(`[run ${runId}] ${readable}`);
        const error = readable ? (inProduction() ? PLANNER_UNAVAILABLE : readable) : RUN_FAILED;
        await saveRun({
          ...base,
          status: "error",
          request: null,
          trips: null,
          answer: null,
          trace: [],
          usage: { llmCalls: 0, promptTokens: 0, completionTokens: 0 },
          messages,
          // Kept so a retry after this failure can still reuse the earlier searches.
          results: parent?.results ?? [],
          error,
        }).catch((saveErr) => console.error(`[run ${runId}] could not save`, saveErr));
        send({ type: "error", runId, message: error });
      } finally {
        if (open) controller.close();
      }
    },
  });
}
