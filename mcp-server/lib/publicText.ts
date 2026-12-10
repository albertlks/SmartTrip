/**
 * What a visitor may see of an error on the deployed site (Issue 062). Messages written for the developer name
 * environment variables, .env.local, server file paths or stack frames; in production those are replaced with a
 * plain message and the detail stays in the server log. In development everything is shown as it is.
 */

export const inProduction = () => process.env.NODE_ENV === "production";

const INTERNAL = [
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/, // an environment variable, like SERPAPI_API_KEY
  /\.env\b/,
  /(?:^|[\s("'=])\/(?:Users|home|var|tmp|private|opt|srv|app)\//, // a server file path
  /\bat .+:\d+:\d+\)?/, // a stack frame
  /\b(?:ENOENT|EACCES|EROFS|ECONNREFUSED|ENOTFOUND)\b/,
];

/** True when the text names something about the server a visitor shouldn't see. */
export function looksInternal(text: string): boolean {
  return INTERNAL.some((pattern) => pattern.test(text));
}

/** The text in development; in production, the fallback when the text looks internal. */
export function forVisitors(text: string, fallback: string): string {
  return inProduction() && looksInternal(text) ? fallback : text;
}

/** Shown in production when the model provider fails: the detail (keys, gateway, budget) is for the operator. */
export const PLANNER_UNAVAILABLE = "The trip planner isn't available right now. Please try again in a few minutes.";

/** Shown when a run fails for a reason the visitor can't act on. */
export const RUN_FAILED = "Something went wrong while planning your trip. Please try again.";

/** Shown in production in place of a failed step's internal detail. */
export const STEP_FAILED = "This step failed on the server.";
