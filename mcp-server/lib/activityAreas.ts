import type { ActivityRecord } from "./activityProviders";
import { haversineMiles } from "./geo";

// Places close enough to visit on the same day share an area letter. The model never sees coordinates, so without this
// it couldn't group a day's places by where they are. Letters are kept per destination for the whole run, so a second
// search (say "museums" after "things to do") labels a place near an earlier one with the same letter.

/** Places within this straight-line distance of a place in an area join that area. */
export const AREA_MILES = 1;

const letter = (n: number) => (n < 26 ? String.fromCharCode(65 + n) : `Z${n - 25}`);

/**
 * Gives each new place an area: the area of the nearest place already labeled (earlier in this list or earlier in the
 * run, same destination) if it is within AREA_MILES, otherwise the next unused letter. Deterministic for the same input.
 */
export function assignAreas(places: ActivityRecord[], known: ActivityRecord[]): ActivityRecord[] {
  const labeled = known.filter((k) => k.area !== undefined);
  const used = new Map<string, Set<string>>();
  for (const k of labeled) used.set(k.destination, (used.get(k.destination) ?? new Set()).add(k.area!));
  return places.map((place) => {
    const existing = labeled.find((k) => k.id === place.id && k.destination === place.destination);
    if (existing) return { ...place, area: existing.area };
    const nearest = labeled
      .filter((k) => k.destination === place.destination)
      .map((k) => ({ k, miles: haversineMiles(k, place) }))
      .filter((c) => c.miles <= AREA_MILES)
      .sort((a, b) => a.miles - b.miles)[0];
    const letters = used.get(place.destination) ?? new Set<string>();
    const area = nearest ? nearest.k.area! : letter(letters.size);
    used.set(place.destination, letters.add(area));
    const withArea = { ...place, area };
    labeled.push(withArea);
    return withArea;
  });
}
