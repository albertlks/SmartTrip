"use client";

import type { Idea } from "@/agent/ideas";
import { cx } from "@/components/ui/cx";
import Link from "next/link";
import { seasonLabel } from "@/lib/ideas";
import type { SavedCard } from "@/lib/savedSearch";
import { useSearch } from "./SearchProvider";

// Decorative bands only: all text sits on the card surface, so contrast comes from the design tokens.
const THEME_BANDS: Record<Idea["theme"], string> = {
  warm: "from-amber-400 to-rose-500",
  winter: "from-sky-400 to-indigo-500",
  food: "from-orange-400 to-red-500",
  adventure: "from-emerald-400 to-teal-600",
  city: "from-violet-500 to-indigo-600",
};

const CARD = "flex h-full w-full flex-col overflow-hidden rounded-lg border border-line bg-surface text-left shadow-card transition-[box-shadow,border-color] duration-150 hover:border-muted hover:shadow-raised";

/**
 * The idea cards. A card with a saved suggested trip (Issue 065) opens it, with a smaller "Use as my search" to fill
 * the search box instead; a card without one fills the search box.
 */
export function IdeaCards({ ideas, monthName, saved = {} }: { ideas: Idea[]; monthName: string; saved?: Record<string, SavedCard> }) {
  const { fillFromIdea } = useSearch();
  return (
    <section aria-labelledby="ideas-heading">
      <h2 id="ideas-heading" className="text-sm font-semibold uppercase tracking-wide text-muted">
        Ideas for {monthName}
      </h2>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {ideas.map((idea) => {
          const trip = saved[idea.airport];
          const band = <span aria-hidden="true" className={cx("h-2 w-full shrink-0 bg-linear-to-r", THEME_BANDS[idea.theme])} />;
          const text = (
            <>
              <span className="font-semibold text-ink">{idea.title}</span>
              <span className="text-sm text-muted">{idea.tagline}</span>
              <span className="mt-2 text-xs font-medium text-muted">
                {idea.destinationCity} · {seasonLabel(idea.months)}
              </span>
            </>
          );
          return (
            <li key={idea.title}>
              {trip ? (
                <div className={CARD}>
                  {band}
                  <Link href={trip.href} className="flex flex-1 flex-col gap-1 px-4 pt-4 pb-2 outline-offset-[-2px]">
                    {text}
                    <span className="mt-1 text-xs font-medium text-accent-strong">{trip.line}</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => fillFromIdea(idea.prompt)}
                    className="mx-4 mb-3 self-start text-xs text-muted underline-offset-2 hover:text-ink hover:underline"
                  >
                    Use as my search<span className="sr-only">: fills the search box with {idea.title}</span>
                  </button>
                </div>
              ) : (
                <button type="button" onClick={() => fillFromIdea(idea.prompt)} className={CARD}>
                  {band}
                  <span className="flex flex-1 flex-col gap-1 p-4">{text}</span>
                  <span className="sr-only">: fills the search box with a sample request</span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
