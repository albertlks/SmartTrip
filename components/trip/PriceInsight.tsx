import { Badge } from "@/components/ui/Badge";
import type { PriceLevelView } from "@/lib/tripRow";

/** Google Flights' price level for the trip's dates, with the usual range and the source. */
export function PriceInsight({ view }: { view: PriceLevelView }) {
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
      <Badge tone={view.tone} title={view.title}>
        {view.text}
      </Badge>
      <span>
        {view.detail && `${view.detail} · `}
        {view.source}
      </span>
    </p>
  );
}
