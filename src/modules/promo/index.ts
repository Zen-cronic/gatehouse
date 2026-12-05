import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, forbidden, notFound, validationError } from '../../http/errors';
import { ANY_MEMBER, created, ok, orgRoute } from '../../http/route';
import { canSee, lockAccess } from '../../shared/access';
import { releaseLapsedHolds } from '../orders/holds';
import { lockEventTicketTypes, queueOnEvent } from '../orders/locks';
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
 * First in every transaction of this module, reads included: the caller's
 * membership and teams are read again, together, and held (`lockAccess`),
 * so a removal or a team change waits; then the event's place in line and
 * its row, shared, so its team cannot change either. The caller must still
 * see the event (404) and still be an owner or staff (403).
 *
 * The list does this too, not only the writes: a promo code is worth money,
 * so who may read it is decided in the same transaction as the read (E10),
 * never from rights that were read before it began.
 */
async function requireEventAccess(tx: Tx, orgId: string, userId: string, eventId: string): Promise<void> {
  const access = await lockAccess(tx, orgId, userId);
  await queueOnEvent(tx, eventId, 'shared');
  const event = await tx.maybeOne<EventRef>('SELECT id, team_id FROM events WHERE id = $1 AND org_id = $2 FOR SHARE', [
    eventId,
    orgId,
  ]);
  if (!event || !canSee(access, event.team_id)) throw notFound();
  if (!ANY_MEMBER.includes(access.role)) throw forbidden();
}

/** The code, always by its id and its event together. */
function readPromoCode(tx: Tx, promoId: string, eventId: string): Promise<PromoCodeWithCount> {
  return tx.one<PromoCodeWithCount>(`SELECT ${PROMO_SELECT} FROM promo_codes c WHERE c.id = $1 AND c.event_id = $2`, [
    promoId,
    eventId,
  ]);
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
        return readPromoCode(tx, inserted.id, eventId);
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
      const rows = await withTransaction(async (tx) => {
        await requireEventAccess(tx, ctx.org.id, ctx.user.id, ctx.res.event.id);
        return tx.rows<PromoCodeWithCount>(
          `SELECT ${PROMO_SELECT}
             FROM promo_codes c
            WHERE c.event_id = $1 AND c.seq > $2
            ORDER BY c.seq
            LIMIT $3`,
          [ctx.res.event.id, ctx.page.after, ctx.page.limit + 1],
        );
      });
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
      const eventId = ctx.res.event.id;
      const promoId = ctx.res.promo.id;
      const promo = await withTransaction(async (tx) => {
        await requireEventAccess(tx, ctx.org.id, ctx.user.id, eventId);
        // A new maximum is compared with the redemptions as they really are.
        // Every ticket type of the event is locked first, in the orders
        // module's order, and the lapsed holds are released: no payment,
        // cancel or new order of this event is then half done, so an order
        // is either paid or pending with a live hold (its redemption counts)
        // or gone (it does not). Without this, a payment that passed its
        // hold check and commits a moment after the hold's end would be
        // counted as lapsed here and then stand as paid.
        const lowering = typeof body.max_redemptions === 'number';
        if (lowering) {
          const ticketTypes = await lockEventTicketTypes(tx, eventId);
          await releaseLapsedHolds(tx, ticketTypes.map((row) => row.id), { locked: true });
        }
        // The code's row lock: order creation takes the same lock before it
        // counts and redeems, so the count read next cannot grow under this
        // change, and no order can redeem against the old maximum after it.
        const locked = await tx.maybeOne('SELECT 1 FROM promo_codes WHERE id = $1 AND event_id = $2 FOR UPDATE', [
          promoId,
          eventId,
        ]);
        if (!locked) throw notFound();
        const current = await readPromoCode(tx, promoId, eventId);
        const endsAt = body.ends_at === undefined ? current.ends_at : body.ends_at;
        checkPromoWindow(current.starts_at, endsAt);
        const max = body.max_redemptions === undefined ? current.max_redemptions : body.max_redemptions;
        if (lowering && max !== null) {
          const { live } = await tx.one<{ live: number }>(
            'SELECT count(*)::int AS live FROM promo_redemptions WHERE promo_code_id = $1 AND released_at IS NULL',
            [promoId],
          );
          if (max < live) {
            throw conflict('max_redemptions_below_used', 'max_redemptions is below the number of redemptions');
          }
        }
        await tx.query(
          'UPDATE promo_codes SET max_redemptions = $3, ends_at = $4, active = $5 WHERE id = $1 AND event_id = $2',
          [promoId, eventId, max, endsAt, body.active ?? current.active],
        );
        return readPromoCode(tx, promoId, eventId);
      });
      return ok({ promo_code: serializePromoCode(promo) });
    },
  });
}
