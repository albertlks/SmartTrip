import type { ReturnFlights, ReturnOption } from "@/mcp-server/lib/returnFlights";
import { formatDay, formatDuration, formatTime, plural } from "./format";
import type { PublicTrip } from "./tripRow";

// Builds an iCalendar (.ics, RFC 5545) file for one saved trip: the outbound flight, the return flight when its options
// were fetched, and the hotel stay with the chosen places to visit. Read-only: it uses only the saved run's fields.
//
// Flight times in the data are local clock times without a zone ("2026-12-11 08:00" in Honolulu). Each airport's zone
// comes from its coordinates (lib/airportZone.ts), and times are written in UTC so every calendar app shows them right.
// A flight whose zone or times are unknown becomes an all-day event instead of a guess.

/** The IANA time zone of an airport code, or undefined when it isn't known. */
export type ZoneOf = (airportCode: string) => string | undefined;

type FlightLike = Pick<
  ReturnOption,
  | "origin"
  | "destination"
  | "originAirport"
  | "destinationAirport"
  | "departDate"
  | "departTime"
  | "arriveDate"
  | "arriveTime"
  | "durationMinutes"
  | "segments"
  | "layovers"
  | "stops"
  | "airline"
  | "flightNumber"
>;

export type CalendarInput = {
  runId: string;
  trip: PublicTrip;
  /** The trip's saved return options, or null when they were never fetched. */
  returns: ReturnFlights | null;
  /** The date the travelers fly home (the trip page's return date). */
  returnDate: string;
  /** Where the trip goes, e.g. "Seattle". */
  place: string;
  zoneOf: ZoneOf;
  /** The file's timestamp (DTSTAMP); fixed in tests. */
  now?: Date;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

/** How far the zone's clock is ahead of UTC at instant t, in ms. */
function offsetMs(zone: string, t: number): number {
  let format = zoneFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    zoneFormats.set(zone, format);
  }
  const part = (type: string) => Number(format.formatToParts(new Date(t)).find((p) => p.type === type)?.value);
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return wall - Math.floor(t / 1000) * 1000;
}

/** A local date and "HH:MM" time in an IANA zone, as an instant. Null for malformed input or an unknown zone. */
export function localToUtc(date: string, time: string, zone: string): Date | null {
  if (!DATE.test(date) || !TIME.test(time)) return null;
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  try {
    // Two passes, so a time just after a daylight-saving change uses the offset in force at that time.
    const first = wall - offsetMs(zone, wall);
    return new Date(wall - offsetMs(zone, first));
  } catch {
    return null;
  }
}

/** Escapes a TEXT value: backslash, semicolon, comma and newlines (RFC 5545 3.3.11). */
export function escapeText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

const encoder = new TextEncoder();

/** Splits a content line into lines of at most 75 bytes, continuation lines starting with a space (RFC 5545 3.1). */
export function foldLine(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    const limit = out.length === 0 ? 75 : 74;
    if (bytes + size > limit) {
      out.push(out.length === 0 ? current : ` ${current}`);
      current = "";
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(out.length === 0 ? current : ` ${current}`);
  return out;
}

const utcStamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const dateValue = (isoDate: string) => isoDate.replace(/-/g, "");

function nextDay(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

type Event = {
  uid: string;
  summary: string;
  description: string;
  location?: string;
  /** Timed (UTC instants) or all-day (inclusive first and last day). */
  when: { start: Date; end: Date } | { firstDay: string; lastDay: string };
};

function eventLines(e: Event, stamp: string): string[] {
  const lines = ["BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${stamp}`];
  if ("start" in e.when) {
    lines.push(`DTSTART:${utcStamp(e.when.start)}`, `DTEND:${utcStamp(e.when.end)}`);
  } else {
    // DTEND of an all-day event is the day after the last day.
    lines.push(`DTSTART;VALUE=DATE:${dateValue(e.when.firstDay)}`, `DTEND;VALUE=DATE:${dateValue(nextDay(e.when.lastDay))}`);
  }
  lines.push(`SUMMARY:${escapeText(e.summary)}`, `DESCRIPTION:${escapeText(e.description)}`);
  if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`);
  // Timed flights show as busy; all-day stays and reminders don't block the travelers' days.
  lines.push(`TRANSP:${"start" in e.when ? "OPAQUE" : "TRANSPARENT"}`, "END:VEVENT");
  return lines;
}

const stopsText = (stops: number) => (stops === 0 ? "Nonstop" : plural(stops, "stop"));

/** "Thu, Dec 11, 8:00 AM" from a local date and time; just the day when the time is missing. */
const localWhen = (date: string, time?: string) => (time && TIME.test(time) ? `${formatDay(date)}, ${formatTime(time)}` : formatDay(date));

function flightEvent(flight: FlightLike, leg: "Outbound" | "Return", uid: string, zoneOf: ZoneOf): Event {
  const segments = flight.segments ?? [];
  const from = segments[0]?.from ?? flight.origin;
  const to = segments.at(-1)?.to ?? flight.destination;
  const summary = `${leg} flight ${from} → ${to}${flight.flightNumber ? ` (${flight.flightNumber})` : ""}`;

  const details: string[] = [[flight.airline, stopsText(flight.stops)].filter(Boolean).join(" · ")];
  for (const s of segments) {
    const number = [s.airline, s.flightNumber].filter(Boolean).join(" ");
    const departs = s.departAt ? ` ${s.departAt.slice(11)}` : "";
    const arrives = s.arriveAt ? ` ${s.arriveAt.slice(11)}` : "";
    details.push(`${number ? `${number}: ` : ""}${s.from}${departs} → ${s.to}${arrives}`);
  }
  for (const l of flight.layovers ?? []) {
    details.push(`Change planes at ${l.airport}${l.minutes ? ` (${formatDuration(l.minutes)}${l.overnight ? ", overnight" : ""})` : ""}`);
  }
  details.push(`Departs ${localWhen(flight.departDate, flight.departTime)} (${from} time).`);
  if (flight.arriveDate || flight.arriveTime) {
    details.push(`Arrives ${localWhen(flight.arriveDate ?? flight.departDate, flight.arriveTime)} (${to} time).`);
  }
  const location = flight.originAirport ? `${flight.originAirport} (${from})` : from;

  const fromZone = zoneOf(from);
  const toZone = zoneOf(to);
  const start = fromZone && flight.departTime ? localToUtc(flight.departDate, flight.departTime, fromZone) : null;
  let end: Date | null = null;
  if (start && toZone && flight.arriveDate && flight.arriveTime) end = localToUtc(flight.arriveDate, flight.arriveTime, toZone);
  if (start && !end && flight.durationMinutes) end = new Date(start.getTime() + flight.durationMinutes * 60_000);

  if (start && end && end > start) {
    return { uid, summary, description: details.join("\n"), location, when: { start, end } };
  }
  details.push("Shown as an all-day event: the exact times or the airports' time zones are not known.");
  return { uid, summary, description: details.join("\n"), location, when: { firstDay: flight.departDate, lastDay: flight.departDate } };
}

function hotelEvent(trip: PublicTrip, place: string, uid: string): Event {
  const h = trip.hotel;
  const details = [
    `${plural(h.nights, "night")} for ${plural(trip.travelers, "traveler")}. Check in ${formatDay(h.checkIn)}, check out ${formatDay(h.checkOut)}.`,
  ];
  const activities = trip.activities ?? [];
  if (activities.length > 0) {
    details.push("", "Places to visit (not scheduled):");
    for (const a of activities) details.push(`- ${a.name}${a.address ? `, ${a.address}` : ""}`);
  }
  const where = [h.area, h.city ?? place].filter(Boolean).join(", ");
  return {
    uid,
    summary: `Hotel: ${h.name}`,
    description: details.join("\n"),
    location: where ? `${h.name}, ${where}` : h.name,
    when: { firstDay: h.checkIn, lastDay: h.checkOut },
  };
}

/**
 * The return option whose fare is the trip's round-trip fare ("Included in your total" on the trip page); the
 * cheapest such option if several are.
 */
export function includedReturn(returns: ReturnFlights | null, fare: number): ReturnOption | null {
  return returns?.options.find((o) => o.price === fare) ?? null;
}

/** The .ics text for one trip, with CRLF line endings. */
export function tripCalendar({ runId, trip, returns, returnDate, place, zoneOf, now = new Date() }: CalendarInput): string {
  const stamp = utcStamp(now);
  const uid = (part: string) => `${runId}-${trip.tripId}-${part}@smarttrip`;
  const events: Event[] = [flightEvent(trip.flight, "Outbound", uid("outbound"), zoneOf)];

  if (returns) {
    const chosen = includedReturn(returns, trip.flight.price);
    if (chosen) {
      events.push(flightEvent(chosen, "Return", uid("return"), zoneOf));
    } else {
      events.push({
        uid: uid("return"),
        summary: `Return flight ${trip.destination} → ${trip.flight.origin} (not chosen yet)`,
        description: "None of the return options found costs the same as the fare in this trip's total, so no flight is picked.",
        when: { firstDay: returnDate, lastDay: returnDate },
      });
    }
  }
  events.push(hotelEvent(trip, place, uid("hotel")));

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SmartTrip//Trip export//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...events.flatMap((e) => eventLines(e, stamp)),
    "END:VCALENDAR",
  ];
  return `${lines.flatMap(foldLine).join("\r\n")}\r\n`;
}

/** "smarttrip-sea-2026-12-11.ics". */
export function calendarFileName(trip: Pick<PublicTrip, "destination" | "flight">): string {
  const code = trip.destination.toLowerCase().replace(/[^a-z0-9]/g, "");
  return `smarttrip-${code || "trip"}-${trip.flight.departDate}.ics`;
}
