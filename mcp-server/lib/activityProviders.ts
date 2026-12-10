import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, getAirport } from "./data";
import { haversineMiles } from "./geo";
import { hotelCity } from "./hotelProviders";
import { providerFor, type Source } from "./providers";
import { ToolFailure } from "./results";
import type { RunContext } from "./runContext";
import { serpapiSearch } from "./serpapi";

// Things to do at a destination, from Google Maps via SerpApi (engine=google_maps, type=search). Field names confirmed
// against data/fixtures/serpapi-maps-SEA-things-to-do.json. No ticket prices: Google Maps doesn't give them, and the
// trip total uses a stated daily allowance instead (see trips.ts).

export class ActivitySearchError extends ToolFailure {}

/** One place to visit, saved in the run context so presentTrips can attach it to a trip by id. */
export type ActivityRecord = {
  kind: "activity";
  id: string;
  source: Source;
  /** The destination airport code the search was for. */
  destination: string;
  name: string;
  /** Google's category, e.g. "Tourist attraction". */
  type?: string;
  /** Google's other categories for the place, without the generic "Tourist attraction" (e.g. "Art museum", "Park"). */
  categories?: string[];
  /**
   * A letter shared by places within about a mile of one another (AREA_MILES), worked out from the coordinates when a
   * search's results are saved for the run. Places in one area can be visited on the same day.
   */
  area?: string;
  rating: number;
  reviews: number;
  /** Google's price level ("$" to "$$$$") when it gave one; never a ticket price. */
  priceLevel?: string;
  address?: string;
  description?: string;
  latitude: number;
  longitude: number;
  /** Straight-line miles from the city centre, when the centre is known (the popular destinations). */
  milesFromCenter?: number;
  /** For SerpApi data: whether it came from the cache, and when it was fetched (ms since epoch). */
  cache?: "hit" | "miss";
  fetchedAt?: number;
};

export type ActivitySearch = { destination: string; query: string };

const MAX_RESULTS = 8;
/** Places with fewer reviews than this are left out: too few to trust the rating. */
export const MIN_REVIEWS = 20;
// Ranking: a Bayesian average pulls a rating toward PRIOR_RATING until it has about PRIOR_WEIGHT reviews behind it, so
// a 4.9 from 30 reviews doesn't outrank a 4.7 from 25,000.
const PRIOR_RATING = 4.0;
const PRIOR_WEIGHT = 100;
export const weightedRating = (rating: number, reviews: number) =>
  (reviews / (reviews + PRIOR_WEIGHT)) * rating + (PRIOR_WEIGHT / (reviews + PRIOR_WEIGHT)) * PRIOR_RATING;

const FIXTURE_DIR = path.join(DATA_DIR, "fixtures");
const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const activityFixtureName = (s: ActivitySearch) => `serpapi-maps-${s.destination}-${slug(s.query)}.json`;

type MapsPlace = {
  title?: string;
  rating?: unknown;
  reviews?: unknown;
  price?: unknown;
  type?: string;
  types?: unknown;
  address?: string;
  description?: string;
  gps_coordinates?: { latitude?: unknown; longitude?: unknown };
};
type MapsResponse = { local_results?: MapsPlace[]; search_parameters?: { q?: string } };

const isNumber = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** The city centre for a destination: the popular destination's coordinates from data/ideas.json, if it is one. */
async function cityCentre(code: string): Promise<{ latitude: number; longitude: number } | null> {
  const ideas = JSON.parse(await readFile(path.join(DATA_DIR, "ideas.json"), "utf8")) as { airport: string; cityLatitude: number; cityLongitude: number }[];
  const idea = ideas.find((i) => i.airport === code);
  return idea ? { latitude: idea.cityLatitude, longitude: idea.cityLongitude } : null;
}

/** The google_maps parameters for a search: "<query> in <city>", centred on the city (or the airport). */
export async function activityParams(search: ActivitySearch): Promise<Record<string, string>> {
  const airport = await getAirport(search.destination);
  if (!airport) throw new ActivitySearchError(`Unknown airport code "${search.destination}". Look it up with lookupAirport first.`);
  const centre = (await cityCentre(search.destination)) ?? airport;
  return {
    type: "search",
    q: `${search.query} in ${hotelCity(airport)}`,
    ll: `@${centre.latitude},${centre.longitude},14z`,
    hl: "en",
  };
}

const MAX_CATEGORIES = 4;

/** Google's categories for a place, as given, minus the generic "Tourist attraction"; undefined when none are left. */
function categoriesOf(types: unknown): string[] | undefined {
  if (!Array.isArray(types)) return undefined;
  const kept = [...new Set(types.filter((t): t is string => typeof t === "string" && t.trim() !== "").map((t) => t.trim()))].filter(
    (t) => t.toLowerCase() !== "tourist attraction",
  );
  return kept.length > 0 ? kept.slice(0, MAX_CATEGORIES) : undefined;
}

/** Maps a Google Maps response: drops places without a rating, coordinates, or enough reviews; best weighted rating first. */
export function mapGoogleMaps(response: MapsResponse, search: ActivitySearch, source: Source, centre: { latitude: number; longitude: number } | null): ActivityRecord[] {
  const prefix = `a-${createHash("sha1").update(`${search.destination}|${slug(search.query)}`).digest("hex").slice(0, 4)}`;
  return (response.local_results ?? [])
    .filter(
      (p): p is MapsPlace & { title: string; rating: number; reviews: number; gps_coordinates: { latitude: number; longitude: number } } =>
        Boolean(p.title) &&
        isNumber(p.rating) &&
        isNumber(p.reviews) &&
        p.reviews >= MIN_REVIEWS &&
        isNumber(p.gps_coordinates?.latitude) &&
        isNumber(p.gps_coordinates?.longitude),
    )
    .sort((a, b) => weightedRating(b.rating, b.reviews) - weightedRating(a.rating, a.reviews))
    .slice(0, MAX_RESULTS)
    .map((p, i) => {
      const at = { latitude: p.gps_coordinates.latitude, longitude: p.gps_coordinates.longitude };
      const record: ActivityRecord = {
        kind: "activity",
        id: `${prefix}-${String(i + 1).padStart(2, "0")}`,
        source,
        destination: search.destination,
        name: p.title,
        type: p.type,
        categories: categoriesOf(p.types),
        rating: p.rating,
        reviews: p.reviews,
        // Only Google's "$" to "$$$$" level; anything else is left out rather than guessed.
        priceLevel: typeof p.price === "string" && /^\${1,4}$/.test(p.price) ? p.price : undefined,
        address: p.address,
        description: p.description ? p.description.slice(0, 160) : undefined,
        ...at,
        milesFromCenter: centre ? haversineMiles(at, centre) : undefined,
      };
      return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined)) as ActivityRecord;
    });
}

/**
 * The saved search for a destination: the one for this query if saved, otherwise the destination's other saved search
 * (its query is reported, so nothing claims to be a search that wasn't made).
 */
async function readFixture(search: ActivitySearch): Promise<{ response: MapsResponse; savedQuery: string }> {
  const saved = (await readdir(FIXTURE_DIR).catch(() => [] as string[])).filter((f) => f.startsWith(`serpapi-maps-${search.destination}-`));
  const name = saved.includes(activityFixtureName(search)) ? activityFixtureName(search) : saved.sort()[0];
  if (!name) {
    throw new ActivitySearchError(
      `No saved activity search for ${search.destination} (expected data/fixtures/${activityFixtureName(search)}). Present the trip without activities.`,
    );
  }
  const response = JSON.parse(await readFile(path.join(FIXTURE_DIR, name), "utf8")) as MapsResponse;
  return { response, savedQuery: response.search_parameters?.q ?? name.replace(/^serpapi-maps-[A-Z]{3}-|\.json$/g, "").replace(/-/g, " ") };
}

/** Places to visit from ACTIVITY_PROVIDER (fixture or serpapi; there are no sample activities). Throws ToolFailure. */
export async function findActivities(
  search: ActivitySearch,
  ctx: RunContext,
): Promise<{ source: Source; results: ActivityRecord[]; savedQuery?: string }> {
  const source = providerFor("ACTIVITY");
  if (source === "mock") {
    throw new ActivitySearchError(
      "There are no sample activities (ACTIVITY_PROVIDER is mock). Present the trip without activities, or set ACTIVITY_PROVIDER to fixture or serpapi.",
    );
  }
  const centre = await cityCentre(search.destination);
  if (source === "fixture") {
    const { response, savedQuery } = await readFixture(search);
    return { source, results: mapGoogleMaps(response, search, source, centre), savedQuery };
  }
  const { response, cache, fetchedAt } = await serpapiSearch<MapsResponse>("google_maps", await activityParams(search), ctx);
  return { source, results: mapGoogleMaps(response, search, source, centre).map((r) => ({ ...r, cache, fetchedAt })) };
}
