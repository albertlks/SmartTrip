import tzLookup from "@photostructure/tz-lookup";
import { getAirport } from "@/mcp-server/lib/data";
import type { ZoneOf } from "./calendar";

// airports.json has coordinates but no time zones; the zone is looked up offline from the coordinates.

/** The IANA time zone at a point, or undefined if the lookup fails. */
export function zoneAt(latitude: number, longitude: number): string | undefined {
  try {
    return tzLookup(latitude, longitude);
  } catch {
    return undefined;
  }
}

/** Looks up the zones of these airport codes once, for the synchronous ZoneOf the calendar builder takes. */
export async function zonesFor(codes: string[]): Promise<ZoneOf> {
  const zones = new Map<string, string>();
  for (const code of new Set(codes.map((c) => c.toUpperCase()))) {
    const airport = await getAirport(code);
    const zone = airport && zoneAt(airport.latitude, airport.longitude);
    if (zone) zones.set(code, zone);
  }
  return (code) => zones.get(code.toUpperCase());
}
