import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, forbidden, notFound, validationError } from '../../http/errors';
import { ANY_MEMBER, created, ok, orgRoute } from '../../http/route';
import { canSee, lockAccess } from '../../shared/access';
import type { Access } from '../../shared/access';
import {
  checkDiscountValue,
  checkPromoWindow,
  createPromoBody,
  PROMO_SELECT,
  serializePromoCode,
  updatePromoBody,
} from './codes';
import type { PromoCodeWithCount } from './codes';

// The promo module: the three organizer routes for an event's promo codes.
// Using a code on an order is in redeem.ts, called by the orders module.

interface EventRef {
  id: string;
  team_id: string | null;
}

/** Stage 2: the event named by the path, in the path's org, and visible to the caller (B7: else 404). */
async function loadEvent(access: Access, eventId: string): Promise<EventRef> {
  const event = await db.maybeOne<EventRef>('SELECT id, team_id FROM events WHERE id = $1 AND org_id = $2', [
    eventId,
    access.orgId,
  ]);
  if (!event || !canSee(access, event.team_id)) throw notFound();
  return event;
}

async function loadPromoCode(eventId: string, promoId: string): Promise<{ id: string }> {
  const row = await db.maybeOne<{ id: string }>('SELECT id FROM promo_codes WHERE id = $1 AND event_id = $2', [
    promoId,
    eventId,
  ]);
  if (!row) throw notFound();
  return row;
}

/**
 * Inside a write transaction: the caller's membership and teams are read
 * again and held (`lockAccess`), and the event row is share-locked so its
 * team cannot change under the write. The caller must still see the event
 * (404) and still be an owner or staff (403).
 */
async function requireEventAccess(tx: Tx, orgId: string, userId: string, eventId: string): Promise<void> {
  const access = await lockAccess(tx, orgId, userId);
  const event = await tx.maybeOne<EventRef>('SELECT id, team_id FROM events WHERE id = $1 AND org_id = $2 FOR SHARE', [
    eventId,
    orgId,
  ]);
  if (!event || !canSee(access, event.team_id)) throw notFound();
  if (!ANY_MEMBER.includes(access.role)) throw forbidden();
}

function readPromoCode(tx: Tx, promoId: string): Promise<PromoCodeWithCount> {
  return tx.one<PromoCodeWithCount>(`SELECT ${PROMO_SELECT} FROM promo_codes c WHERE c.id = $1`, [promoId]);
}

export function register(app: FastifyInstance): void {
  // POST /api/orgs/{orgId}/events/{eventId}/promo-codes
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/events/:eventId/promo-codes',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.access, ctx.params.eventId as string) }),
    body: createPromoBody,
    handler: async (ctx) => {
      const body = ctx.body;
      checkDiscountValue(body.discount_type, body.discount_value);
      checkPromoWindow(body.starts_at, body.ends_at);
      const ticketTypeIds = [...new Set(body.ticket_type_ids)];
      const eventId = ctx.res.event.id;
      const promo = await withTransaction(async (tx) => {
        await requireEventAccess(tx, ctx.org.id, ctx.user.id, eventId);
        if (ticketTypeIds.length > 0) {
          const found = await tx.rows('SELECT id FROM ticket_types WHERE event_id = $1 AND id = ANY ($2::uuid[])', [
            eventId,
            ticketTypeIds,
          ]);
          if (found.length !== ticketTypeIds.length) {
            throw validationError('ticket_type_ids names a ticket type that is not part of this event');
          }
        }
        // The code is stored in upper case, so the unique constraint ignores case.
        const inserted = await tx.maybeOne<{ id: string }>(
          `INSERT INTO promo_codes
             (event_id, code, discount_type, discount_value, max_redemptions, ticket_type_ids, starts_at, ends_at, active)
           VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8, $9)
           ON CONFLICT (event_id, code) DO NOTHING
           RETURNING id`,
          [
            eventId,
            body.code.toUpperCase(),
            body.discount_type,
            body.discount_value,
            body.max_redemptions,
            ticketTypeIds,
            body.starts_at,
            body.ends_at,
            body.active,
          ],
        );
        if (!inserted) throw conflict('promo_code_taken', 'This event already has a promo code with this code');
        return readPromoCode(tx, inserted.id);
      });
      return created({ promo_code: serializePromoCode(promo) });
    },
  });

  // GET /api/orgs/{orgId}/events/{eventId}/promo-codes
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/events/:eventId/promo-codes',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.access, ctx.params.eventId as string) }),
    paginated: true,
    handler: async (ctx) => {
      const rows = await db.rows<PromoCodeWithCount>(
        `SELECT ${PROMO_SELECT}
           FROM promo_codes c
          WHERE c.event_id = $1 AND c.seq > $2
          ORDER BY c.seq
          LIMIT $3`,
        [ctx.res.event.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, serializePromoCode));
    },
  });

  // PATCH /api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}
  orgRoute(app, {
    method: 'PATCH',
    path: '/api/orgs/:orgId/events/:eventId/promo-codes/:promoId',
    roles: ANY_MEMBER,
    load: async (ctx) => {
      const event = await loadEvent(ctx.access, ctx.params.eventId as string);
      return { event, promo: await loadPromoCode(event.id, ctx.params.promoId as string) };
    },
    body: updatePromoBody,
    handler: async (ctx) => {
      const body = ctx.body;
      const promo = await withTransaction(async (tx) => {
        await requireEventAccess(tx, ctx.org.id, ctx.user.id, ctx.res.event.id);
        // The code's row lock: order creation takes the same lock before it
        // counts and redeems, so the count read next cannot grow under this
        // change, and no order can redeem against the old maximum after it.
        await tx.query('SELECT 1 FROM promo_codes WHERE id = $1 FOR UPDATE', [ctx.res.promo.id]);
        const current = await readPromoCode(tx, ctx.res.promo.id);
        const endsAt = body.ends_at === undefined ? current.ends_at : body.ends_at;
        checkPromoWindow(current.starts_at, endsAt);
        const max = body.max_redemptions === undefined ? current.max_redemptions : body.max_redemptions;
        if (max !== null && max < current.redemptions) {
          throw conflict('max_redemptions_below_used', 'max_redemptions is below the number of redemptions');
        }
        await tx.query('UPDATE promo_codes SET max_redemptions = $2, ends_at = $3, active = $4 WHERE id = $1', [
          current.id,
          max,
          endsAt,
          body.active ?? current.active,
        ]);
        return readPromoCode(tx, current.id);
      });
      return ok({ promo_code: serializePromoCode(promo) });
    },
  });
}
