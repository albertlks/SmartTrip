"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AccessRequiredError, RunClientError, startRun, type RunEvent } from "@/lib/runClient";
import { useAccess } from "@/components/access/AccessProvider";

export type RunnerPhase =
  | { kind: "idle" }
  | { kind: "running"; events: RunEvent[]; startedAt: number }
  | { kind: "error"; message: string; access?: "required" | "off" };

/** The agent's one question, and the run to continue when the user answers it. */
export type Question = { text: string; runId: string };

/**
 * Runs a search and follows it: progress events while it works, its question if it asks one, a readable error
 * if it fails, and the results page when it is done. Shared by the landing page and the results page.
 */
export function useRunner({ beforeNavigate }: { beforeNavigate?: (runId: string) => Promise<void> } = {}) {
  const router = useRouter();
  const access = useAccess();
  const [phase, setPhase] = useState<RunnerPhase>({ kind: "idle" });
  const [question, setQuestion] = useState<Question | null>(null);
  // Set when a finished search opened its results page.
  const navigatedAway = useRef(false);

  // Next.js keeps visited pages alive and restores them as they were, so a page left on "Searching…" would come
  // back stuck there (Back button or "New search"). Hiding the page runs this cleanup; reset it then.
  useEffect(
    () => () => {
      if (!navigatedAway.current) return;
      navigatedAway.current = false;
      setPhase({ kind: "idle" });
    },
    [],
  );

  /** Starts a run (continuing parentRunId's conversation when given). Resolves with how it ended. */
  async function run(message: string, parentRunId: string | null): Promise<RunEvent["type"] | null> {
    setPhase({ kind: "running", events: [], startedAt: Date.now() });
    try {
      const final = await startRun(message, parentRunId, (event) =>
        setPhase((p) => (p.kind === "running" ? { ...p, events: [...p.events, event] } : p)),
      );
      // A run that stopped early still has a results page: its trips (marked unconfirmed), or why there are none.
      if (final.type === "done" || final.type === "stopped_early") {
        await beforeNavigate?.(final.runId);
        // Stays "running" until the results page replaces this one; the cleanup above resets it once hidden.
        navigatedAway.current = true;
        router.push(`/results/${final.runId}`);
      } else if (final.type === "needs_input") {
        setQuestion({ text: final.question, runId: final.runId });
        setPhase({ kind: "idle" });
      } else if (final.type === "error") {
        setPhase({ kind: "error", message: final.message });
      }
      return final.type;
    } catch (err) {
      if (err instanceof AccessRequiredError) {
        // The session expired or was never there: the page swaps the error for the code form.
        access.refresh();
        setPhase({ kind: "error", message: err.message, access: err.access });
        return null;
      }
      const message = err instanceof RunClientError ? err.message : "Something went wrong. Please try again.";
      setPhase({ kind: "error", message });
      return null;
    }
  }

  return {
    phase,
    running: phase.kind === "running",
    question,
    run,
    /** Shows a message without starting a run (e.g. an empty request). */
    fail: (message: string) => setPhase({ kind: "error", message }),
    /** Forgets the question and any error. */
    reset: () => {
      setQuestion(null);
      setPhase({ kind: "idle" });
    },
  };
}
