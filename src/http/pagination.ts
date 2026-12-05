import { createHmac, timingSafeEqual } from 'node:crypto';
import { getConfig } from '../config';
import { validationError } from './errors';

// Pagination (D7, D8, E8). Every list is ordered by the `seq` column, oldest
// first. The cursor holds the seq of the last item of the page and a MAC
// over that seq and the list's binding (GET, path with its ids, and the
// route's declared filters), so the server only accepts a cursor it issued
// for that same list. A different `limit` is fine.

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;
const MAC_BYTES = 16;
const ZERO = 0x30;
const NINE = 0x39;

export interface PageRequest {
  /** Page size, 1 to 100. Query with `LIMIT limit + 1` to learn whether more rows follow. */
  limit: number;
  /** Return rows with `seq > after`. 0 for the first page. */
  after: number;
  /** What the cursor is bound to. Set by the route helper. */
  binding: string;
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

let cursorKey: Buffer | undefined;

function mac(binding: string, seq: string): Buffer {
  cursorKey ??= getConfig().deriveKey('cursor-v1');
  return createHmac('sha256', cursorKey).update(`${binding}\n${seq}`).digest().subarray(0, MAC_BYTES);
}

export function encodeCursor(binding: string, seq: number): string {
  const text = String(seq);
  return Buffer.concat([mac(binding, text), Buffer.from(text, 'ascii')]).toString('base64url');
}

function decodeCursor(binding: string, cursor: unknown): number {
  const invalid = validationError('cursor is not valid for this list');
  if (typeof cursor !== 'string' || cursor.length < 23 || cursor.length > 64 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw invalid;
  }
  const digits = Buffer.from(cursor, 'base64url').subarray(MAC_BYTES);
  // The sequence number is read byte by byte: only the bytes "0" to "9"
  // count as digits, and no text decoding is involved.
  if (digits.length < 1 || digits.length > 16 || digits[0] === ZERO) throw invalid;
  let seq = 0;
  for (const byte of digits) {
    if (byte < ZERO || byte > NINE) throw invalid;
    seq = seq * 10 + (byte - ZERO);
  }
  if (!Number.isSafeInteger(seq)) throw invalid;
  // The cursor must be, character for character, the one this server issues
  // for that position in this list. That one comparison covers the MAC and
  // every other spelling or byte form of the same value.
  const issued = Buffer.from(encodeCursor(binding, seq), 'ascii');
  const given = Buffer.from(cursor, 'ascii');
  if (given.length !== issued.length || !timingSafeEqual(given, issued)) throw invalid;
  return seq;
}

function parseLimit(raw: unknown): number {
  if (raw === undefined) return DEFAULT_LIMIT;
  // Any run of digits is a number, however long (the URL length is already capped).
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
    throw validationError('limit must be a whole number from 1 up');
  }
  const digits = raw.replace(/^0+/, '');
  if (digits === '') throw validationError('limit must be a whole number from 1 up');
  if (digits.length > 3) return MAX_LIMIT;
  return Math.min(Number(digits), MAX_LIMIT);
}

/** Reads `?limit=` and `?cursor=`. Any problem is 400 `validation_error`. */
export function parsePageRequest(query: Record<string, unknown>, binding: string): PageRequest {
  const limit = parseLimit(query.limit);
  const after = query.cursor === undefined ? 0 : decodeCursor(binding, query.cursor);
  return { limit, after, binding };
}

/**
 * Builds `{items, next_cursor}` from rows that were read with
 * `WHERE seq > page.after ORDER BY seq LIMIT page.limit + 1`.
 */
export function buildPage<R extends { seq: number }, T>(
  page: PageRequest,
  rows: R[],
  serialize: (row: R) => T,
): Page<T> {
  const slice = rows.length > page.limit ? rows.slice(0, page.limit) : rows;
  const last = slice[slice.length - 1];
  return {
    items: slice.map(serialize),
    next_cursor: rows.length > page.limit && last ? encodeCursor(page.binding, last.seq) : null,
  };
}
