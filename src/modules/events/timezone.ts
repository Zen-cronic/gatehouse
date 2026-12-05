// Time zones and wall-clock times (D18, D19).
//
// A zone is an IANA name. `Intl` alone is not a validator: it also accepts raw
// offsets such as "+05:00", ignores case, and canonicalises aliases. So a
// name must look like an IANA name (letters first, every segment starting
// with a capital), be known to the runtime, and be written in the runtime's
// own casing.
//
// A local time is resolved by asking `Intl` for the zone's offset just before
// and just after the wall-clock time, and keeping each candidate instant
// whose own offset agrees. No candidate: the time falls in a spring-forward
// gap. Two candidates: a fall-back overlap, resolved to the earlier one.

/** IANA shape: segments of letters, digits, `_`, `-` and `+`, each starting with a capital letter. */
const ZONE_PATTERN = /^[A-Z][A-Za-z0-9_+-]*(?:\/[A-Z][A-Za-z0-9_+-]*)*$/;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat | null {
  const cached = formatters.get(zone);
  if (cached) return cached;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      era: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      numberingSystem: 'latn',
    });
  } catch {
    return null;
  }
  formatters.set(zone, formatter);
  return formatter;
}

/** True when `zone` is an IANA time zone name the runtime knows, written in its usual casing. */
export function isValidTimeZone(zone: string): boolean {
  if (zone.length === 0 || zone.length > 64 || !ZONE_PATTERN.test(zone)) return false;
  const formatter = formatterFor(zone);
  if (!formatter) return false;
  const resolved = formatter.resolvedOptions().timeZone;
  // Same name in another case ("america/toronto") is refused; a different
  // name is an alias the runtime canonicalised ("Asia/Kolkata").
  if (resolved.toLowerCase() === zone.toLowerCase() && resolved !== zone) return false;
  return true;
}

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Milliseconds of a wall-clock time read as if it were UTC. Works for years below 100. */
function wallMillis(w: WallClock): number {
  const d = new Date(0);
  d.setUTCFullYear(w.year, w.month - 1, w.day);
  d.setUTCHours(w.hour, w.minute, w.second, 0);
  return d.getTime();
}

/**
 * Parses `YYYY-MM-DDTHH:mm` or `YYYY-MM-DDTHH:mm:ss` with no offset (D18).
 * Returns null for any other form and for dates or times that do not exist
 * on a calendar (30 February, hour 24, second 60).
 */
export function parseLocalTime(input: string): WallClock | null {
  const match = LOCAL_PATTERN.exec(input);
  if (!match) return null;
  const [, y, mo, d, h, mi, s = '00'] = match;
  const w: WallClock = {
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: Number(h),
    minute: Number(mi),
    second: Number(s),
  };
  if (w.year < 1 || w.month < 1 || w.month > 12 || w.day < 1) return null;
  if (w.hour > 23 || w.minute > 59 || w.second > 59) return null;
  const check = new Date(wallMillis(w));
  if (check.getUTCMonth() !== w.month - 1 || check.getUTCDate() !== w.day) return null;
  return w;
}

/** The zone's offset from UTC at an instant, in milliseconds. */
function offsetAt(formatter: Intl.DateTimeFormat, instant: number): number {
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(instant))) parts[part.type] = part.value;
  let year = Number(parts.year);
  if (parts.era === 'BC' || parts.era === 'B') year = 1 - year;
  const local = wallMillis({
    year,
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  });
  return local - Math.floor(instant / 1000) * 1000;
}

const DAY = 86_400_000;

/**
 * The UTC instant of a wall-clock time in a zone. Returns null when that time
 * does not exist there (a spring-forward gap). A time that occurs twice
 * resolves to the earlier occurrence.
 */
export function localToUtc(local: WallClock, zone: string): Date | null {
  const formatter = formatterFor(zone);
  if (!formatter) return null;
  const wall = wallMillis(local);
  // Real zones change offset at most once in any 48 hours, so the offsets a
  // day before and a day after cover every reading of this wall-clock time.
  const offsets = new Set([offsetAt(formatter, wall - DAY), offsetAt(formatter, wall), offsetAt(formatter, wall + DAY)]);
  let best: number | null = null;
  for (const offset of offsets) {
    const instant = wall - offset;
    if (offsetAt(formatter, instant) !== offset) continue;
    if (best === null || instant < best) best = instant;
  }
  return best === null ? null : new Date(best);
}
