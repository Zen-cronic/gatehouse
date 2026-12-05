import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { notFound } from '../../http/errors';
import { created, noContent, ok, orgRoute, OWNER_ONLY, replay, userRoute } from '../../http/route';
import { serializeLedgerEntry } from '../../shared/serializers';
import { setEventCancelHandler } from '../events';
import { cancelEventEffects } from './event-cancel';
import { readLedgerPage } from './ledger';
import { refundBody, refundTickets } from './refund';
import { joinWaitlist, leaveWaitlist, loadWaitlistTarget, waitlistPosition } from './waitlist';

/**
 * The refunds module: the refund route, the ledger route, the waitlist
 * routes, and what cancelling an event does to its orders and tickets.
 */
export function register(app: FastifyInstance): void {
  setEventCancelHandler(cancelEventEffects);

  // POST /api/orgs/{orgId}/orders/{orderId}/refunds
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/orders/:orderId/refunds',
    roles: OWNER_ONLY,
    load: async (ctx) => {
      // An order of another org is the same 404 as an unknown id.
      const order = await db.maybeOne<{ id: string; event_id: string }>(
        'SELECT id, event_id FROM orders WHERE id = $1 AND org_id = $2',
        [ctx.params.orderId, ctx.org.id],
      );
      if (!order) throw notFound();
      return { order };
    },
    body: refundBody,
    idempotencyKey: true,
    handler: async (ctx) => {
      const result = await refundTickets({
        orgId: ctx.org.id,
        orderId: ctx.res.order.id,
        eventId: ctx.res.order.event_id,
        userId: ctx.user.id,
        idempotencyKey: ctx.idempotencyKey,
        ticketIds: ctx.body.ticket_ids,
      });
      return replay(result.status, result.body);
    },
  });

  // GET /api/orgs/{orgId}/ledger
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/ledger',
    roles: OWNER_ONLY,
    paginated: true,
    handler: async (ctx) => {
      const page = await readLedgerPage(ctx.org.id, ctx.user.id, ctx.page.after, ctx.page.limit);
      return ok({ ...ctx.paginate(page.rows, serializeLedgerEntry), summary: page.summary });
    },
  });

  // POST /api/events/{eventId}/ticket-types/{ttId}/waitlist
  userRoute(app, {
    method: 'POST',
    path: '/api/events/:eventId/ticket-types/:ttId/waitlist',
    load: (ctx) => loadWaitlistTarget(ctx.params.eventId as string, ctx.params.ttId as string),
    handler: async (ctx) => {
      const position = await joinWaitlist(ctx.user.id, ctx.res.eventId, ctx.res.ticketTypeId);
      return created({ position });
    },
  });

  // DELETE /api/events/{eventId}/ticket-types/{ttId}/waitlist
  userRoute(app, {
    method: 'DELETE',
    path: '/api/events/:eventId/ticket-types/:ttId/waitlist',
    load: (ctx) => loadWaitlistTarget(ctx.params.eventId as string, ctx.params.ttId as string),
    handler: async (ctx) => {
      if (!(await leaveWaitlist(ctx.user.id, ctx.res.ticketTypeId))) throw notFound();
      return noContent();
    },
  });

  // GET /api/events/{eventId}/ticket-types/{ttId}/waitlist/me
  userRoute(app, {
    method: 'GET',
    path: '/api/events/:eventId/ticket-types/:ttId/waitlist/me',
    load: (ctx) => loadWaitlistTarget(ctx.params.eventId as string, ctx.params.ttId as string),
    handler: async (ctx) => {
      const position = await waitlistPosition(ctx.user.id, ctx.res.ticketTypeId);
      if (position === null) throw notFound();
      return ok({ position });
    },
  });
}
