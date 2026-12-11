import type { Idea } from "@/agent/ideas";
import type { Snapshot } from "@/agent/snapshotStore";
import { formatDayRange, formatMoney } from "@/lib/format";

/**
 * Saved suggested trips on the page (Issue 065): which idea cards open one, what the card says about it, and the
 * note at the top of a snapshot's pages. Snapshots are captured from Honolulu, so dates are Honolulu's.
 */

const CITY: Record<string, string> = { HNL: "Honolulu" };

/** "2026-12-10T23:30:00Z" -> "Dec 10, 2026", the day it was in Honolulu. */
export function savedOn(capturedAt: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "Pacific/Honolulu" }).format(new Date(capturedAt));
}

/** What a card with a saved trip links to and says. */
export type SavedCard = { href: string; line: string };

/**
 * The cards that open a saved trip, by airport: those with a snapshot whose trip hasn't left yet (today is
 * YYYY-MM-DD). A card without one keeps filling the search box.
 */
export function savedCards(ideas: Idea[], snapshots: Iterable<Snapshot>, today: string): Record<string, SavedCard> {
  const shown = new Set(ideas.map((i) => i.airport));
  const cards: Record<string, SavedCard> = {};
  for (const { snapshot, run } of snapshots) {
    if (!shown.has(snapshot.idea) || snapshot.departDate <= today) continue;
    const best = run.trips?.[0];
    const from = CITY[snapshot.origin] ?? snapshot.origin;
    cards[snapshot.idea] = {
      href: `/results/${run.runId}`,
      line: `Saved search · ${formatDayRange(snapshot.departDate, snapshot.returnDate)} from ${from}${best ? ` · best match ${formatMoney(best.totals.total)}` : ""}`,
    };
  }
  return cards;
}

/** The note at the top of a snapshot's results and trip pages. */
export function savedSearchNote(capturedAt: string, departDate: string | undefined, returnDate: string | undefined): { title: string; body: string } {
  const on = savedOn(capturedAt);
  const dates = departDate && returnDate ? ` for ${formatDayRange(departDate, returnDate)}` : "";
  return {
    title: `Saved search from ${on}`,
    body: `SmartTrip searched this live on ${on}${dates}. Prices and availability may have changed since. Changing it runs a new live search, which needs an access code.`,
  };
}
