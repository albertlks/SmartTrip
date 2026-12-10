import type { NextRequest } from "next/server";
import { requireAccess } from "@/lib/access";

/**
 * The first check on starting a search or a refine (Issue 060), which spends model tokens and SerpApi searches:
 * without a valid session cookie it gets a 401 before any route code runs. The route checks again with the same
 * function, because Proxy is an optimistic check, not the only gate. The return-flight route checks inside, after
 * loading the run: only a live search spends anything, and saved or sample return flights stay open to everyone.
 */
export function proxy(request: NextRequest) {
  if (request.method !== "POST") return;
  return requireAccess(request) ?? undefined;
}

export const config = {
  matcher: ["/api/run"],
};
