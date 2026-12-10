/**
 * The limits on what one search may spend (Issue 059), in one place. Each can be set with an environment variable;
 * an unset or empty variable means the default. A value that isn't a positive whole number is a configuration
 * mistake, so it throws instead of silently falling back.
 *
 * | Variable                      | Default | What it limits                                                         |
 * |-------------------------------|---------|------------------------------------------------------------------------|
 * | SERPAPI_MONTHLY_LIMIT         | 250     | Live SerpApi searches per calendar month (UTC), the free plan's quota  |
 * | AGENT_DEADLINE_SECONDS        | 120     | Wall-clock time for one run, from its first model call                 |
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
export const runDeadlineMs = () => positiveInt("AGENT_DEADLINE_SECONDS", 120) * 1000;
export const maxCompletionTokens = () => positiveInt("AGENT_MAX_COMPLETION_TOKENS", 4000);
export const maxRunTokens = () => positiveInt("AGENT_MAX_RUN_TOKENS", 250_000);
export const maxConversationChars = () => positiveInt("AGENT_MAX_CONVERSATION_CHARS", 80_000);
export const maxConversationTurns = () => positiveInt("AGENT_MAX_CONVERSATION_TURNS", 8);

export const capRunsPerIpHour = () => positiveInt("CAP_RUNS_PER_IP_HOUR", 10);
export const capRunsPerSessionDay = () => positiveInt("CAP_RUNS_PER_SESSION_DAY", 30);
export const capRunsPerDay = () => positiveInt("CAP_RUNS_PER_DAY", 100);
export const capSerpapiPerDay = () => positiveInt("CAP_SERPAPI_PER_DAY", 40);
export const capTokensPerDay = () => positiveInt("CAP_TOKENS_PER_DAY", 4_000_000);
