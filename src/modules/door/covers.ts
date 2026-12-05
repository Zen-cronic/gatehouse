import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { badRequest, conflict, notFound } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute, publicRoute, raw } from '../../http/route';
import { coverUrl } from '../../shared/serializers';
import { loadOrgEvent, lockCallerMembership } from './load';

// Cover images (D38, E6). The type is read from the first bytes of the file
// only; the file name and the declared Content-Type are ignored. Images live
// in event_covers, one row per event, and events.has_cover is kept in step.

export const MAX_COVER_BYTES = 5_242_880;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const JPEG_END = Buffer.from([0xff, 0xd9]);

type CoverType = 'image/png' | 'image/jpeg';

/**
 * A complete PNG: the signature, an IHDR chunk first, and chunks that each fit
 * in the file up to an IEND chunk. Bytes after IEND are ignored.
 */
function isCompletePng(data: Buffer): boolean {
  let at = PNG_SIGNATURE.length;
  let first = true;
  while (at + 12 <= data.length) {
    const length = data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    if (first && (type !== 'IHDR' || length !== 13)) return false;
    first = false;
    const next = at + 12 + length;
    if (next > data.length) return false;
    if (type === 'IEND') return true;
    at = next;
  }
  return false;
}

/** Start-of-frame markers: C0 to CF except DHT (C4), JPG (C8) and DAC (CC). */
function isFrameMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/**
 * A complete JPEG: the start marker, header segments that fit in the file,
 * a frame header before the start of scan, and an end marker after it.
 */
function isCompleteJpeg(data: Buffer): boolean {
  let at = 2;
  let frame = false;
  while (at + 4 <= data.length) {
    if (data[at] !== 0xff) return false;
    const marker = data[at + 1] as number;
    if (marker === 0xff) {
      at += 1; // a fill byte before the marker
      continue;
    }
    if (marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) return false;
    const length = data.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > data.length) return false;
    if (isFrameMarker(marker)) frame = true;
    if (marker === 0xda) {
      return frame && data.indexOf(JPEG_END, at + 2 + length) !== -1;
    }
    at += 2 + length;
  }
  return false;
}

/** The image type from the file's bytes, or null for anything that is not a complete PNG or JPEG. */
export function detectCoverType(data: Buffer): CoverType | null {
  if (data.length >= PNG_SIGNATURE.length && data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return isCompletePng(data) ? 'image/png' : null;
  }
  if (data.length >= JPEG_SIGNATURE.length && data.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) {
    return isCompleteJpeg(data) ? 'image/jpeg' : null;
  }
  return null;
}

export function registerCoverRoutes(app: FastifyInstance): void {
  // PUT /api/orgs/{orgId}/events/{eventId}/cover
  orgRoute(app, {
    method: 'PUT',
    path: '/api/orgs/:orgId/events/:eventId/cover',
    roles: ANY_MEMBER,
    load: loadOrgEvent,
    upload: { field: 'file', maxFileBytes: MAX_COVER_BYTES },
    handler: async (ctx) => {
      const data = ctx.file.data;
      const contentType = detectCoverType(data);
      if (!contentType) throw badRequest('unsupported_media_type', 'The cover must be a PNG or JPEG image');
      await withTransaction(async (tx) => {
        // The caller must still be a member with this right when the cover is written.
        await lockCallerMembership(tx, ctx.org.id, ctx.user.id, ANY_MEMBER);
        // The row lock orders this upload against a cancellation of the event.
        const event = await tx.maybeOne<{ status: string }>(
          'SELECT status FROM events WHERE id = $1 AND org_id = $2 FOR UPDATE',
          [ctx.res.event.id, ctx.org.id],
        );
        if (!event) throw notFound();
        if (event.status === 'cancelled') throw conflict('event_cancelled', 'The event is cancelled');
        await tx.query(
          `INSERT INTO event_covers (event_id, content_type, bytes, byte_size, updated_at)
           VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (event_id) DO UPDATE
             SET content_type = EXCLUDED.content_type,
                 bytes = EXCLUDED.bytes,
                 byte_size = EXCLUDED.byte_size,
                 updated_at = EXCLUDED.updated_at`,
          [ctx.res.event.id, contentType, data, data.length],
        );
        await tx.query('UPDATE events SET has_cover = true WHERE id = $1', [ctx.res.event.id]);
      });
      return ok({ cover_url: coverUrl(ctx.res.event.id) });
    },
  });

  // GET /api/events/{eventId}/cover: published events only (D38).
  publicRoute(app, {
    method: 'GET',
    path: '/api/events/:eventId/cover',
    load: async (ctx) => {
      const cover = await db.maybeOne<{ content_type: CoverType; bytes: Buffer }>(
        `SELECT c.content_type, c.bytes
           FROM event_covers c
           JOIN events e ON e.id = c.event_id
          WHERE c.event_id = $1 AND e.status = 'published'`,
        [ctx.params.eventId],
      );
      if (!cover) throw notFound();
      return cover;
    },
    handler: async (ctx) =>
      raw(200, ctx.res.content_type, ctx.res.bytes, {
        'X-Content-Type-Options': 'nosniff',
        // The bytes are only ever shown as an image, never run as a page.
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Disposition': 'inline',
      }),
  });
}
