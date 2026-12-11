import { cx } from "@/components/ui/cx";
import { savedSearchNote } from "@/lib/savedSearch";

/** The note at the top of a saved suggested trip's pages (Issue 065): when it was searched, and that prices move. */
export function SavedSearchNote({
  capturedAt,
  departDate,
  returnDate,
  className,
}: {
  capturedAt: string;
  departDate?: string | null;
  returnDate?: string | null;
  className?: string;
}) {
  const note = savedSearchNote(capturedAt, departDate ?? undefined, returnDate ?? undefined);
  return (
    <div role="note" className={cx("rounded-lg border border-line bg-raised px-5 py-4", className)}>
      <p className="text-sm font-semibold text-ink">{note.title}</p>
      <p className="mt-1 text-sm text-muted">{note.body}</p>
    </div>
  );
}
