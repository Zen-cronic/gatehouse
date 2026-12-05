import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { badRequest, conflict, notFound } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute, publicRoute, raw } from '../../http/route';
import { coverUrl } from '../../shared/serializers';
import { queueOnEvent } from '../orders';
import { assertCanSee, loadOrgEvent, lockDoorAccess } from './load';

// Cover images (D38, E6). The type is read from the first bytes of the file
// only; the file name and the declared Content-Type are ignored. Images live
// in event_covers, one row per event, and events.has_cover is kept in step.

export const MAX_COVER_BYTES = 5_242_880;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

type CoverType = 'image/png' | 'image/jpeg';

/**
 * The image type from the file's first bytes only (D38): the 8-byte PNG
 * signature is a PNG and FF D8 FF is a JPEG, whatever follows. Anything else,
 * an empty file or one shorter than a signature included, is null. The rest
 * of the file is not parsed; it is only ever served as an image, with
 * nosniff and a sandboxing policy.
 */
export function detectCoverType(data: Buffer): CoverType | null {
  if (data.length >= PNG_SIGNATURE.length && data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return 'image/png';
  }
  if (data.length >= JPEG_SIGNATURE.length && data.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) {
    return 'image/jpeg';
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
        // The caller's access as it is now (membership, role and teams).
        const access = await lockDoorAccess(tx, ctx.org.id, ctx.user.id, ANY_MEMBER);
        // A change to the event row: first its turn in the event's queue, alone, so a line of
        // orders or check-ins (shared row locks that overlap) cannot keep it waiting. Then the
        // row lock, which orders this upload against a cancellation or a team change of the event.
        await queueOnEvent(tx, ctx.res.event.id, 'exclusive');
        const event = await tx.maybeOne<{ status: string; team_id: string | null }>(
          'SELECT status, team_id FROM events WHERE id = $1 AND org_id = $2 FOR UPDATE',
          [ctx.res.event.id, ctx.org.id],
        );
        if (!event) throw notFound();
        assertCanSee(access, event.team_id);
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
