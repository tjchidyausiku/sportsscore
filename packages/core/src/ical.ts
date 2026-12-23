/** iCalendar (RFC 5545) output, for feeds that calendar apps subscribe to. */

export interface CalendarEvent {
  /** Stays the same for as long as the event exists, so that apps update it in place. */
  uid: string;
  start: Date;
  end: Date;
  updatedAt: Date;
  summary: string;
  description?: string;
  location?: string;
  url?: string;
  status: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';
}

const PRODID = '-//Sports Score//Calendar//EN';
const MAX_LINE_OCTETS = 75;

const NEWLINE = /\r\n|[\r\n\u0085\u2028\u2029]/g;
const CONTROL = /\p{Cc}/gu;

/** A TEXT value: nothing in it can end its property or start another. */
function text(value: string): string {
  return value
    .replace(/[\\;,]/g, '\\$&')
    .replace(NEWLINE, '\\n')
    .replace(CONTROL, '');
}

/** A URI value, which has no escapes: line breaks and control characters are dropped. */
function uri(value: string): string {
  return value.replace(NEWLINE, '').replace(CONTROL, '');
}

/** `20260704T130000Z` */
function utc(date: Date): string {
  return date.toISOString().replace(/[-:]|\.\d{3}/g, '');
}

/** The length of one code point in UTF-8. */
function utf8Octets(char: string): number {
  const code = char.codePointAt(0) as number;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

/**
 * Splits a line into physical lines of at most 75 octets of UTF-8, between
 * characters. A continuation starts with a space, which counts.
 */
function fold(line: string): string {
  let folded = '';
  let octets = 0;
  for (const char of line) {
    const size = utf8Octets(char);
    if (octets + size > MAX_LINE_OCTETS) {
      folded += '\r\n ';
      octets = 1;
    }
    folded += char;
    octets += size;
  }
  return folded;
}

function eventLines(event: CalendarEvent): string[] {
  const updated = utc(event.updatedAt);
  return [
    'BEGIN:VEVENT',
    `UID:${text(event.uid)}`,
    `DTSTAMP:${updated}`,
    `LAST-MODIFIED:${updated}`,
    `DTSTART:${utc(event.start)}`,
    `DTEND:${utc(event.end)}`,
    `SUMMARY:${text(event.summary)}`,
    ...(event.description ? [`DESCRIPTION:${text(event.description)}`] : []),
    ...(event.location ? [`LOCATION:${text(event.location)}`] : []),
    ...(event.url ? [`URL:${uri(event.url)}`] : []),
    `STATUS:${event.status}`,
    'END:VEVENT',
  ];
}

/** A whole calendar file. The same input gives the same output. */
export function buildCalendar(cal: { name: string; events: CalendarEvent[] }): string {
  const name = text(cal.name);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODID}`,
    'CALSCALE:GREGORIAN',
    // The name, as older apps and RFC 7986 read it.
    `X-WR-CALNAME:${name}`,
    `NAME:${name}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    ...cal.events.flatMap(eventLines),
    'END:VCALENDAR',
  ];
  return lines.map((line) => `${fold(line)}\r\n`).join('');
}
