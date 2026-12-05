// Timestamps. Responses use UTC with whole seconds: YYYY-MM-DDTHH:mm:ssZ (D3).

/** A database timestamp as the API shows it, or null. */
export function toIso(value: Date | null | undefined): string | null {
  if (!value) return null;
  return `${value.toISOString().slice(0, 19)}Z`;
}

/** Same as `toIso` for a column that is never null. */
export function toIsoRequired(value: Date): string {
  return `${value.toISOString().slice(0, 19)}Z`;
}

const TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Parses an input timestamp. It must carry `Z` or a numeric offset; seconds
 * and fractions are optional. Returns null for anything else, including
 * dates that do not exist. Fractions of a second are dropped.
 */
export function parseTimestamp(input: unknown): Date | null {
  if (typeof input !== 'string' || input.length > 40) return null;
  const match = TIMESTAMP_PATTERN.exec(input);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '00', zone] = match;
  if (year === '0000') return null;
  const wallClock = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const asUtc = new Date(`${wallClock}Z`);
  if (Number.isNaN(asUtc.getTime()) || asUtc.toISOString().slice(0, 19) !== wallClock) return null;
  let offsetMinutes = 0;
  if (zone !== 'Z' && zone !== undefined) {
    const hours = Number(zone.slice(1, 3));
    const minutes = Number(zone.slice(4, 6));
    if (hours > 14 || minutes > 59) return null;
    offsetMinutes = (hours * 60 + minutes) * (zone.startsWith('-') ? -1 : 1);
  }
  const result = new Date(asUtc.getTime() - offsetMinutes * 60_000);
  const resultYear = result.getUTCFullYear();
  if (resultYear < 1 || resultYear > 9999) return null;
  return result;
}

/**
 * A stored local time (YYYY-MM-DDTHH:mm:ss) as the API shows it: seconds
 * appear only when they are not zero (D18).
 */
export function formatLocalTime(stored: string): string {
  return stored.endsWith(':00') && stored.length === 19 ? stored.slice(0, 16) : stored;
}
