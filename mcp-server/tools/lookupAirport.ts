import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { loadAirports, type Airport } from "../lib/data";
import { jsonResult, toolError } from "../lib/results";

const MAX_RESULTS = 5;

export const lookupAirportInput = z.object({
  query: z
    .string()
    .trim()
    .min(2, 'query must be at least 2 characters: a city, airport name, or code, e.g. "Seattle" or "SEA".')
    .describe('City (add the state or country to tell same-named cities apart, e.g. "Portland, Maine"), airport name, alias, or 3-letter code, e.g. "Seattle", "LA", or "PDX".'),
});

const SIZE_ORDER = { large: 0, medium: 1, small: 2 };

/** Lowercase without accents or dots, so "Cancun" matches "Cancún" and "L.A." matches "LA". */
const normalize = (s: string) =>
  s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();

/** US state codes, so "Seattle, WA" and "Portland OR" can name the state. OurAirports' region is the full name. */
const US_STATES: Record<string, string> = {
  al: "Alabama", ak: "Alaska", az: "Arizona", ar: "Arkansas", ca: "California", co: "Colorado", ct: "Connecticut",
  de: "Delaware", dc: "District of Columbia", fl: "Florida", ga: "Georgia", hi: "Hawaii", id: "Idaho", il: "Illinois",
  in: "Indiana", ia: "Iowa", ks: "Kansas", ky: "Kentucky", la: "Louisiana", me: "Maine", md: "Maryland",
  ma: "Massachusetts", mi: "Michigan", mn: "Minnesota", ms: "Mississippi", mo: "Missouri", mt: "Montana",
  ne: "Nebraska", nv: "Nevada", nh: "New Hampshire", nj: "New Jersey", nm: "New Mexico", ny: "New York",
  nc: "North Carolina", nd: "North Dakota", oh: "Ohio", ok: "Oklahoma", or: "Oregon", pa: "Pennsylvania",
  ri: "Rhode Island", sc: "South Carolina", sd: "South Dakota", tn: "Tennessee", tx: "Texas", ut: "Utah",
  vt: "Vermont", va: "Virginia", wa: "Washington", wv: "West Virginia", wi: "Wisconsin", wy: "Wyoming",
};
const STATE_NAMES = new Set(Object.values(US_STATES).map(normalize));
const isUsState = (s: string) => s in US_STATES || STATE_NAMES.has(s);

/** The names a city field answers to: "Sydney (Mascot)" -> "sydney"; "Honolulu, Oahu" -> "honolulu". */
function cityNames(city: string): string[] {
  const full = normalize(city);
  const base = full.replace(/\s*\([^)]*\)/g, "").trim();
  return [full, base, base.split(",")[0].trim()];
}

/**
 * The airports in the place a qualifier names: a US state ("WA", "Maine"), a region name, or a country code ("JP").
 * null when it names no place in the data, so an unknown qualifier ("Australia") is ignored rather than matching nothing.
 */
function inPlace(airports: Airport[], qualifier: string): Airport[] | null {
  const q = normalize(qualifier);
  const state = US_STATES[q] ? normalize(US_STATES[q]) : null;
  const found = state
    ? airports.filter((a) => a.country === "US" && normalize(a.region) === state)
    : airports.filter((a) => normalize(a.region) === q || a.country.toLowerCase() === q);
  return found.length ? found : null;
}

/**
 * The ways to read a query: as typed, then as a place plus a qualifier after a comma ("Portland, Maine") or a trailing
 * US state ("Washington DC", "Portland OR"). The reading whose best match is strongest wins.
 */
function readings(query: string): { place: string; qualifier?: string }[] {
  const q = normalize(query);
  const out: { place: string; qualifier?: string }[] = [{ place: q }];
  if (q.includes(",")) {
    const [place, ...rest] = q.split(",");
    out.push({ place: place.trim(), qualifier: rest.join(",").trim() });
  } else {
    const words = q.split(" ");
    for (const n of [2, 1]) {
      const tail = words.slice(-n).join(" ");
      if (words.length > n && isUsState(tail)) out.push({ place: words.slice(0, -n).join(" "), qualifier: tail });
    }
  }
  return out.filter((r) => r.place.length > 0);
}

type Ranked = { a: Airport; r: number };

/**
 * Exact code (0), then an exact city or alias (1: "Seattle", "NYC", "Maui"), then a match at the start of a word in the
 * code, city, name, or an alias (2, only for 3 or more characters). Among exact matches the city's main airport comes
 * first; within each step, larger airports come first.
 */
function ranked(airports: Airport[], place: string): Ranked[] {
  const escaped = place.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const partial = place.length >= 3 ? new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}`, "u") : null;
  const rank = (a: Airport) => {
    const keywords = (a.keywords ?? []).map(normalize);
    if (a.code.toLowerCase() === place) return 0;
    if (cityNames(a.city).includes(place) || keywords.includes(place)) return 1;
    if (partial && [a.code.toLowerCase(), normalize(a.city), normalize(a.name), ...keywords].some((f) => partial.test(f))) return 2;
    return -1;
  };
  const main = (x: Ranked) => (x.r <= 1 && x.a.main ? 1 : 0);
  return airports
    .map((a) => ({ a, r: rank(a) }))
    .filter(({ r }) => r >= 0)
    .sort((x, y) => x.r - y.r || main(y) - main(x) || SIZE_ORDER[x.a.type] - SIZE_ORDER[y.a.type]);
}

/** Up to 5 airports for a city, airport name, alias, or code, best match first. */
export function lookupAirport(airports: Airport[], query: string) {
  let best: Ranked[] = [];
  for (const { place, qualifier } of readings(query)) {
    const pool = qualifier ? (inPlace(airports, qualifier) ?? airports) : airports;
    const found = ranked(pool, place);
    if (found.length && (!best.length || found[0].r < best[0].r)) best = found;
  }
  return best.slice(0, MAX_RESULTS).map(({ a }) => ({ code: a.code, name: a.name, city: a.city }));
}

export function registerLookupAirport(server: McpServer) {
  server.registerTool(
    "lookupAirport",
    {
      title: "Look up airport",
      description:
        "Find airport codes by city (\"Portland, Maine\" or \"Seattle, WA\" picks the state), airport name, alias (e.g. \"NYC\", \"LA\"), or code. Use this when the user names a city instead of an airport code, " +
        "then pass the result's `code` to searchFlights origin/destination. " +
        `Returns { count, results: [{ code, name, city }] } with at most ${MAX_RESULTS} matches, best match first; ` +
        "when a city has several airports, the first is its main (largest) airport.",
      inputSchema: lookupAirportInput,
      annotations: { readOnlyHint: true },
    },
    async ({ query }) => {
      const results = lookupAirport(await loadAirports(), query);
      if (results.length === 0) {
        return toolError(`No airport found for "${query}". Try the nearest major city instead, e.g. "Seattle" or "Portland".`);
      }
      return jsonResult({ count: results.length, results });
    },
  );
}
