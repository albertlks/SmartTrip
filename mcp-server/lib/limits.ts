/**
 * The limits on what one search may spend (Issue 059), in one place. Each can be set with an environment variable;
 * an unset or empty variable means the default. A value that isn't a positive whole number is a configuration
 * mistake, so it throws instead of silently falling back.
 *
 * | Variable                      | Default | What it limits                                                         |
 * |-------------------------------|---------|------------------------------------------------------------------------|
 * | SERPAPI_MONTHLY_LIMIT         | 250     | Live SerpApi searches per calendar month (UTC), the free plan's quota  |
 * | AGENT_DEADLINE_SECONDS        | 120     | Wall-clock time for one run, from its first model call (at most 150)   |
 * | AGENT_MAX_COMPLETION_TOKENS   | 4000    | Tokens the model may write in one call (max_tokens)                    |
 * | AGENT_MAX_RUN_TOKENS          | 250000  | Prompt plus completion tokens for one run                              |
 * | AGENT_MAX_CONVERSATION_CHARS  | 80000   | Size of the conversation a refine continues (the earlier turns)        |
 * | AGENT_MAX_CONVERSATION_TURNS  | 8       | User messages in one conversation, the new one included                |
 *
 *
 * The caps on the whole site (Issue 061), counted in shared storage so every server instance sees the same numbers.
 * Days are UTC days; the IP window is a clock hour. Each refuses with "Demo limit reached" and makes no paid call.
 *
 * | Variable                      | Default | What it limits                                                         |
 * |-------------------------------|---------|------------------------------------------------------------------------|
 * | CAP_RUNS_PER_IP_HOUR          | 10      | Searches, refines and answers from one IP address per hour             |
 * | CAP_RUNS_PER_SESSION_DAY      | 30      | The same per access-code session (Issue 060), per day                  |
 * | CAP_RUNS_PER_DAY              | 100     | All searches on the site per day                                       |
 * | CAP_SERPAPI_PER_DAY           | 40      | Live SerpApi searches per day (any caller)                             |
 * | CAP_TOKENS_PER_DAY            | 4000000 | Model tokens per day, checked before a run starts                      |
 *
 * The defaults come from the "after" evaluation (Issue 057): the longest run took 31 seconds, 90k prompt tokens over 9
 * model calls, and at most about 1k completion tokens in a call; one run's conversation was at most 18k characters.
 */

export class LimitConfigError extends Error {}

function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new LimitConfigError(`${name} must be a whole number above 0, not "${raw}".`);
  return n;
}

export const serpapiMonthlyLimit = () => positiveInt("SERPAPI_MONTHLY_LIMIT", 250);
/**
 * The run route's maxDuration (app/api/run/route.ts), the time the host gives one request before cutting it off.
 * Next.js needs it written there as a plain number, so it is repeated here and a test checks the two match.
 */
export const RUN_ROUTE_MAX_SECONDS = 180;
/** Time left after the deadline to finish the last tool call and save the run before the host cuts the request off. */
export const SAVE_MARGIN_SECONDS = 30;

/** The run deadline; above RUN_ROUTE_MAX_SECONDS less the margin, the host would cut runs off before they are saved. */
export const runDeadlineMs = () => {
  const seconds = positiveInt("AGENT_DEADLINE_SECONDS", 120);
  const most = RUN_ROUTE_MAX_SECONDS - SAVE_MARGIN_SECONDS;
  if (seconds > most) {
    throw new LimitConfigError(
      `AGENT_DEADLINE_SECONDS must be at most ${most}: the run route stops at ${RUN_ROUTE_MAX_SECONDS} seconds and needs ${SAVE_MARGIN_SECONDS} to save the run.`,
    );
  }
  return seconds * 1000;
};
export const maxCompletionTokens = () => positiveInt("AGENT_MAX_COMPLETION_TOKENS", 4000);
export const maxRunTokens = () => positiveInt("AGENT_MAX_RUN_TOKENS", 250_000);
export const maxConversationChars = () => positiveInt("AGENT_MAX_CONVERSATION_CHARS", 80_000);
export const maxConversationTurns = () => positiveInt("AGENT_MAX_CONVERSATION_TURNS", 8);

export const capRunsPerIpHour = () => positiveInt("CAP_RUNS_PER_IP_HOUR", 10);
export const capRunsPerSessionDay = () => positiveInt("CAP_RUNS_PER_SESSION_DAY", 30);
export const capRunsPerDay = () => positiveInt("CAP_RUNS_PER_DAY", 100);
export const capSerpapiPerDay = () => positiveInt("CAP_SERPAPI_PER_DAY", 40);
export const capTokensPerDay = () => positiveInt("CAP_TOKENS_PER_DAY", 4_000_000);
