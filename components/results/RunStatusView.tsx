import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/States";
import type { PublicRun } from "@/lib/tripRow";

const newSearch = (
  <Link href="/" className={buttonClass({ variant: "secondary" })}>
    Start a new search
  </Link>
);

/** Why a run stopped before choosing trips, by the limit it hit (runs saved before Issue 059 hit the step cap). */
const STOPPED: Record<NonNullable<PublicRun["stopReason"]>, string> = {
  steps: "It ran out of steps before choosing trips. Try a simpler request, for example one destination.",
  deadline: "It ran out of time before choosing trips. Try again, or try a simpler request, for example one destination.",
  tokens: "It reached its usage limit before choosing trips. Try a simpler request, for example one destination.",
};

/** What the results page shows for a run without trips: an empty result or an error. Questions are answered in RefineControls. */
export function RunStatusView({ run }: { run: PublicRun }) {
  if (run.status === "stopped_early") {
    return (
      <ErrorState title="The search stopped before it finished" action={newSearch}>
        {STOPPED[run.stopReason ?? "steps"]}
      </ErrorState>
    );
  }
  if (run.status === "error") {
    return (
      <ErrorState title="That search didn't work" action={newSearch}>
        {run.error ?? "Something went wrong while planning your trip. Please try again."}
      </ErrorState>
    );
  }
  return (
    <EmptyState title="No trips to show" action={newSearch}>
      {run.answer || "The search finished without finding a trip that fits. Try other dates, a nearby destination, or a higher budget."}
    </EmptyState>
  );
}
