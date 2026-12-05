import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { forbidden, notFound } from '../../http/errors';
import { ANY_MEMBER, created, noContent, ok, orgRoute, replay, userRoute } from '../../http/route';
import { canSee, isLeadAnywhere, mayHandleMoney } from '../../shared/access';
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
    // An owner, or a lead of the order's event (Addendum A). The role alone
    // no longer decides, so every member passes here and `authorize` decides.
    roles: ANY_MEMBER,
    load: async (ctx) => {
      // An order of another org, and one of an event the caller's teams do
      // not let them see, are the same 404 as an unknown id.
      const order = await db.maybeOne<{ id: string; event_id: string; team_id: string | null }>(
        `SELECT o.id, o.event_id, e.team_id
           FROM orders o
           JOIN events e ON e.id = o.event_id
          WHERE o.id = $1 AND o.org_id = $2`,
        [ctx.params.orderId, ctx.org.id],
      );
      if (!order || !canSee(ctx.access, order.team_id)) throw notFound();
      return { order };
    },
    authorize: (ctx) => {
      // Staff who see the order but do not lead its event, staff in no team included.
      if (!mayHandleMoney(ctx.access, ctx.res.order.team_id)) throw forbidden();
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
    // An owner (every entry), or a lead of at least one team (the entries of
    // the events they lead). Other staff: 403.
    roles: ANY_MEMBER,
    authorize: (ctx) => {
      if (ctx.access.role !== 'owner' && !isLeadAnywhere(ctx.access)) throw forbidden();
    },
    paginated: true,
    handler: async (ctx) => {
      const page = await readLedgerPage(ctx.access, ctx.page.after, ctx.page.limit);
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
