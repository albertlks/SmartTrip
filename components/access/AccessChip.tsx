"use client";

import { useAccess } from "./AccessProvider";

/** "Live search on" in the header once a code was accepted, with a way to sign this browser out (Issue 060). */
export function AccessChip() {
  const { status, lock } = useAccess();
  if (status !== "unlocked") return null;
  return (
    <span className="flex items-center gap-1 rounded-full bg-success-soft py-1 pl-3 pr-1 text-xs font-medium text-success">
      Live search on
      <button
        type="button"
        onClick={() => void lock()}
        className="rounded-full px-2 py-0.5 text-ink hover:bg-surface"
        title="Sign this browser out of live search"
      >
        Lock
      </button>
    </span>
  );
}
