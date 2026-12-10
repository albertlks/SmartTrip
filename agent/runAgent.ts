import OpenAI from "openai";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createServer } from "../mcp-server/createServer";
import { loadAirports } from "../mcp-server/lib/data";
import { maxCompletionTokens, maxRunTokens, runDeadlineMs } from "../mcp-server/lib/limits";
import { newRunContext, type StoredResult } from "../mcp-server/lib/runContext";
import type { Revision } from "../mcp-server/lib/revisions";
import type { Trip } from "../mcp-server/lib/trips";
import { lookupAirport } from "../mcp-server/tools/lookupAirport";
import { createLlm, llmProvider } from "./llm";
import { recordRequest, recordRequestTool, type TripRequest } from "./recordRequest";
import { localToday, systemPrompt } from "./systemPrompt";

type Message = OpenAI.Chat.ChatCompletionMessageParam;

// presentTrips computes every total, so the agent doesn't get estimateTransport or checkBudget: given them, it
// called them several times per run to redo the same arithmetic. They stay in the MCP server for the Inspector.
export const TRIP_TOOLS = new Set(["lookupAirport", "searchFlights", "searchHotels", "searchActivities", "getWeather", "presentTrips", "budgetGap", "loadSkill"]);
// Each step re-sends the whole conversation, so cap it to protect the budget.
const DEFAULT_MAX_STEPS = 20;
const RECORD_NUDGE =
  "(SmartTrip) Before answering, call recordRequest with what you understood from my message. " +
  "If something essential is missing, put your one question in its question field.";
const PRESENT_NUDGE =
  "(SmartTrip) Before answering, call presentTrips with the packages you recommend, so the totals come from the server. " +
  "Don't add up totals yourself.";

/** Resolves a place the user named ("Seattle", "SEA") to its main airport code, the way lookupAirport does. */
async function airportOf(): Promise<(place: string) => string | undefined> {
  const airports = await loadAirports();
  return (place) => lookupAirport(airports, place)[0]?.code;
}

/** Every airport lookupAirport offers for a place, so validateItinerary accepts any of a city's airports (JFK or EWR). */
async function airportsOf(): Promise<(place: string) => string[]> {
  const airports = await loadAirports();
  return (place) => lookupAirport(airports, place).map((a) => a.code);
}

export type TraceEntry = {
  step: number;
  name: string;
  /** The arguments as the model sent them (JSON text, possibly invalid). */
  args: string;
  isError: boolean;
  /** The tool's text result, or why the call could not be made. */
  result: string;
  ms: number;
};

export type AgentEvent =
  | { type: "llm_request"; step: number; model: string; provider: string }
  | { type: "llm_response"; step: number; promptTokens: number; completionTokens: number }
  | { type: "tool_call"; step: number; name: string; args: string }
  | { type: "tool_result"; entry: TraceEntry };

export type AgentStatus = "done" | "needs_input" | "stopped_early";
/** Why a run stopped early: the step cap, the run's deadline, or its token budget (Issue 059). */
export type StopReason = "steps" | "deadline" | "tokens";

export type AgentResult = {
  /** done: final answer; needs_input: answer is the one question for the user; stopped_early: a limit was hit. */
  status: AgentStatus;
  /** What the agent understood, from its last recordRequest call in this run. */
  request: TripRequest | null;
  /** The trips from the last successful presentTrips call, ranked; null if none were presented. */
  trips: Trip[] | null;
  /** The final text or the question, or null if the run stopped early. */
  answer: string | null;
  /** Over-budget revision rounds this run finished (budgetGap then presentTrips), in order; at most 2. */
  revisions: Revision[];
  trace: TraceEntry[];
  /** Which limit stopped the run, when status is stopped_early. */
  stopReason?: StopReason;
  /** LLM calls and tokens this run used (tokens are 0 when the provider doesn't report them). */
  usage: { llmCalls: number; promptTokens: number; completionTokens: number };
  /** The conversation without the system prompt, to pass back in with the user's next message. */
  messages: Message[];
  /** Every search result this conversation has seen (earlier turns' and this run's), to pass back in with the next message. */
  results: StoredResult[];
};

function maxSteps(): number {
  const n = Number(process.env.AGENT_MAX_STEPS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_STEPS;
}

/** Lets tests swap in a scripted LLM so they make no API calls, and fix "today" so saved fixtures' dates still count as future. */
export type AgentDeps = {
  llm?: Pick<OpenAI, "chat">;
  today?: string;
  /** Search results from earlier turns of this conversation, so a follow-up can reuse their ids instead of searching again. */
  priorResults?: StoredResult[];
};

/**
 * Runs the planner on a conversation (user and earlier assistant/tool messages, no system prompt).
 * Tools run in-process over MCP. Throws on LLM failures; describeLlmError turns them into readable text.
 */
export async function runAgent(
  messages: Message[],
  onEvent?: (event: AgentEvent) => void,
  deps: AgentDeps = {},
): Promise<AgentResult> {
  const provider = llmProvider();
  const llm = deps.llm ?? createLlm(provider);
  const today = deps.today ?? localToday();
  const conversation: Message[] = [{ role: "system", content: systemPrompt(today) }, ...messages];
  const trace: TraceEntry[] = [];
  let request: TripRequest | null = null;
  // Each reminder is sent at most once per run.
  let recordNudged = false;
  let presentNudged = false;
  const usage = { llmCalls: 0, promptTokens: 0, completionTokens: 0 };
  const ctx = newRunContext();
  for (const r of deps.priorResults ?? []) ctx.results.set(r.id, r);
  ctx.today = today;
  // The run's deadline: aborts a model call or live search in progress, and the loop stops at its next step.
  const deadline = new AbortController();
  const deadlineMs = runDeadlineMs();
  const timer = setTimeout(() => deadline.abort(new Error(`The run's ${deadlineMs / 1000}-second deadline passed.`)), deadlineMs);
  ctx.signal = deadline.signal;
  const tokenBudget = maxRunTokens();
  const result = (status: AgentStatus, answer: string | null, stopReason?: StopReason): AgentResult => ({
    status,
    ...(stopReason ? { stopReason } : {}),
    request,
    trips: ctx.trips ?? null,
    answer,
    revisions: ctx.revisions ?? [],
    trace,
    usage,
    messages: conversation.slice(1),
    results: [...ctx.results.values()],
  });

  const server = createServer(ctx);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const mcp = new Client({ name: "smarttrip-agent", version: "0.2.0" });
  await mcp.connect(clientTransport);

  /** Runs one tool call and returns its text result. recordRequest is handled here; the rest go to MCP. */
  async function callTool(
    name: string,
    args: string,
    question: string | null,
  ): Promise<{ text: string; isError: boolean; asked?: string | null }> {
    if (name === "recordRequest") {
      const recorded = recordRequest(args, today, await airportOf());
      if ("error" in recorded) return { text: recorded.error, isError: true };
      request = recorded.request;
      const { travelers, budget, departDate, returnDate, origin, destinations, preferences } = recorded.request;
      const codesFor = await airportsOf();
      ctx.request = {
        travelers,
        budget,
        departDate,
        returnDate,
        originCodes: origin ? codesFor(origin) : [],
        destinationCodes: destinations.map(codesFor),
        preferences,
      };
      const text = JSON.stringify({ recorded: true, missing: recorded.request.missing });
      return { text, isError: false, asked: recorded.request.question };
    }
    if (!request) {
      return { text: `Not run: call recordRequest first with what you understood from the user's message.`, isError: true };
    }
    if (question) {
      return { text: "Not run: waiting for the user's answer to your question.", isError: true };
    }
    try {
      const res = await mcp.callTool({ name, arguments: JSON.parse(args) });
      return { text: res.content.map((c) => (c.type === "text" ? c.text : "")).join(""), isError: res.isError === true };
    } catch (err) {
      // Bad JSON from the model: send the error back so it can retry.
      return { text: `Could not call ${name}: ${err instanceof Error ? err.message : String(err)}`, isError: true };
    }
  }

  try {
    const { tools } = await mcp.listTools();
    const llmTools: OpenAI.Chat.ChatCompletionTool[] = [
      recordRequestTool,
      ...tools
        .filter((t) => TRIP_TOOLS.has(t.name))
        .map((t): OpenAI.Chat.ChatCompletionTool => {
          const { $schema: _, ...parameters } = t.inputSchema as Record<string, unknown>;
          return { type: "function", function: { name: t.name, description: t.description, parameters } };
        }),
    ];

    const limit = maxSteps();
    const maxTokens = maxCompletionTokens();
    for (let step = 1; step <= limit; step++) {
      // Checked before each model call, so a run can go over its token budget by at most one call.
      if (deadline.signal.aborted) return result("stopped_early", null, "deadline");
      if (usage.promptTokens + usage.completionTokens >= tokenBudget) return result("stopped_early", null, "tokens");
      onEvent?.({ type: "llm_request", step, model: provider.model, provider: provider.name });
      let response: OpenAI.Chat.ChatCompletion;
      try {
        response = await llm.chat.completions.create(
          { model: provider.model, messages: conversation, tools: llmTools, max_tokens: maxTokens },
          { signal: deadline.signal },
        );
      } catch (err) {
        if (deadline.signal.aborted) return result("stopped_early", null, "deadline");
        throw err;
      }
      const promptTokens = response.usage?.prompt_tokens ?? 0;
      const completionTokens = response.usage?.completion_tokens ?? 0;
      usage.llmCalls++;
      usage.promptTokens += promptTokens;
      usage.completionTokens += completionTokens;
      onEvent?.({ type: "llm_response", step, promptTokens, completionTokens });
      const message = response.choices[0].message;
      conversation.push(message);

      if (!message.tool_calls?.length) {
        // Never read meaning out of prose: ask once for the structured request instead.
        if (!request && !recordNudged) {
          recordNudged = true;
          conversation.push({ role: "user", content: RECORD_NUDGE });
          continue;
        }
        // Totals must come from presentTrips, not the model's own arithmetic.
        if (request && !ctx.trips && !presentNudged) {
          presentNudged = true;
          conversation.push({ role: "user", content: PRESENT_NUDGE });
          continue;
        }
        return result("done", message.content ?? "");
      }

      // recordRequest goes first so a question in it stops the other calls in the same turn.
      const calls = message.tool_calls
        .filter((c) => c.type === "function")
        .sort((a, b) => Number(b.function.name === "recordRequest") - Number(a.function.name === "recordRequest"));
      let question: string | null = null;
      for (const call of calls) {
        const { name, arguments: args } = call.function;
        onEvent?.({ type: "tool_call", step, name, args });
        const started = Date.now();
        const { text, isError, asked } = await callTool(name, args, question);
        if (asked !== undefined) question = asked;
        const entry: TraceEntry = { step, name, args, isError, result: text, ms: Date.now() - started };
        trace.push(entry);
        onEvent?.({ type: "tool_result", entry });
        conversation.push({ role: "tool", tool_call_id: call.id, content: text });
      }

      if (question) {
        // Ending on an assistant message keeps the conversation valid when the user's answer is appended.
        conversation.push({ role: "assistant", content: question });
        return result("needs_input", question);
      }
    }
    return result("stopped_early", null, "steps");
  } finally {
    clearTimeout(timer);
    await mcp.close();
    await server.close();
  }
}
