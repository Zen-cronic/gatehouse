import { createCipheriv, createHmac, timingSafeEqual } from 'node:crypto';
import { getConfig } from '../config';
import { validationError } from './errors';

// Pagination (D7, D8, E8). Every list is ordered by the `seq` column, oldest
// first. A cursor stands for the seq of the last item of a page. It is
// opaque and belongs to one list and one caller:
//
//   tag    = HMAC(binding, seq), 16 bytes
//   cursor = base64url(tag + AES-CTR(seq, iv = tag))
//
// The binding is the list (GET, the path with its ids, the route's declared
// filters) and the caller (the user id, and the org id on an org route). The
// tag authenticates the seq for that binding, and it is also the IV that
// hides the seq, so a cursor shows neither the position nor how many rows
// exist. The same position in the same list for the same caller always
// gives the same cursor, and only that exact text is accepted. A different
// `limit` is fine.

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;
const TAG_BYTES = 16;
const SEQ_BYTES = 8;
const CURSOR_PATTERN = /^[A-Za-z0-9_-]{32}$/;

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

let keys: { tag: Buffer; seq: Buffer } | undefined;

function cursorKeys(): { tag: Buffer; seq: Buffer } {
  keys ??= { tag: getConfig().deriveKey('cursor-tag-v2'), seq: getConfig().deriveKey('cursor-seq-v2') };
  return keys;
}

function tagFor(binding: string, seqBytes: Buffer): Buffer {
  // The seq has a fixed length and comes first, so the two parts cannot run into each other.
  return createHmac('sha256', cursorKeys().tag).update(seqBytes).update(binding).digest().subarray(0, TAG_BYTES);
}

function cipherSeq(tag: Buffer, bytes: Buffer): Buffer {
  // CTR mode: the same operation hides and reveals.
  return createCipheriv('aes-256-ctr', cursorKeys().seq, tag).update(bytes);
}

export function encodeCursor(binding: string, seq: number): string {
  const seqBytes = Buffer.alloc(SEQ_BYTES);
  seqBytes.writeBigUInt64BE(BigInt(seq));
  const tag = tagFor(binding, seqBytes);
  return Buffer.concat([tag, cipherSeq(tag, seqBytes)]).toString('base64url');
}

function decodeCursor(binding: string, cursor: unknown): number {
  const invalid = validationError('cursor is not valid for this list');
  if (typeof cursor !== 'string' || !CURSOR_PATTERN.test(cursor)) throw invalid;
  const raw = Buffer.from(cursor, 'base64url');
  const seq = cipherSeq(raw.subarray(0, TAG_BYTES), raw.subarray(TAG_BYTES)).readBigUInt64BE();
  if (seq < 1n || seq > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid;
  // The cursor must be, character for character, the one this server issues
  // for that position in this list to this caller. That one comparison
  // covers the tag and every other spelling or byte form of the same value.
  const issued = Buffer.from(encodeCursor(binding, Number(seq)), 'ascii');
  const given = Buffer.from(cursor, 'ascii');
  if (given.length !== issued.length || !timingSafeEqual(given, issued)) throw invalid;
  return Number(seq);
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
