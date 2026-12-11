import path from "node:path";
import type { NextConfig } from "next";

/**
 * Files the server reads at run time, by path, which the build's file tracing can't see on its own (Issue 062).
 * Shipped with every server route. scripts/check-trace.ts checks a build against these lists.
 */
export const SHIPPED_DATA = [
  "./data/airports.json",
  "./data/ideas.json",
  "./data/flights.json",
  "./data/hotels.json",
  "./data/demo-requests.json",
  "./data/fixtures/**/*",
  "./data/snapshots/**/*",
  "./skills/**/*",
  "./mcp-server/prompts/**/*",
];

/**
 * Never shipped: local cache, saved runs (people's conversations), counters, eval output, raw captures, and env files.
 * Tracing picks some of these up because the code reads data/ by computed paths.
 */
export const PRIVATE_DATA = [
  "./data/cache/**/*",
  "./data/runs/**/*",
  "./data/counters/**/*",
  "./data/eval/**/*",
  "./data/raw/**/*",
  "./.env*",
];

/** Sent with every response (Issue 066): no MIME sniffing, no framing by other sites, and no full URLs to them. */
export const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  // Don't advertise the framework (X-Powered-By: Next.js).
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  partialPrefetching: true,
  // Keys are route globs; "/*" is every route.
  outputFileTracingIncludes: { "/*": SHIPPED_DATA },
  outputFileTracingExcludes: { "/*": PRIVATE_DATA },
  turbopack: {
    // There is another package-lock.json in the home folder; pin the root so Next.js doesn't look above the repo.
    root: path.resolve(__dirname),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
