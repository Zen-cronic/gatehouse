import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { forbidden, notFound } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute, replay, userRoute } from '../../http/route';
import { registerLoop } from '../../shared/loops';
import { serializeOrder, serializeTicket } from '../../shared/serializers';
import { setWaitlistPromoter } from '../../shared/stock';
import { createOrder, createOrderBody } from './checkout';
import { sweepExpiredOrders } from './holds';
import { purgeOldIdempotencyKeys } from './idempotency';
import { cancelOrder, payBody, payOrder } from './payment';
import { promoteWaitlist } from './promoter';
import { listOrdersOfOrg, listOrdersOfUser, listTicketsOfHolder, loadVisibleOrder, ticketsOfOrder } from './read';

// What other modules may use from this one (see docs/ARCHITECTURE.md):
// the pricing function, the idempotency helpers, the order status
// transitions, and the locks and hold release that keep stock right.
export { priceOrder } from './pricing';
export type { PricedLine, PricedOrder, PricingLine } from './pricing';
export { claimIdempotencyKey, requestFingerprint, storeIdempotentResponse } from './idempotency';
export type { IdempotencyClaim, IdempotencyScope, IdempotentOperation } from './idempotency';
export { canTransition, ORDER_TRANSITIONS, transitionOrder, transitionOrderOrConflict } from './state';
export type { OrderTransition } from './state';
export { lockEvent, lockTicketTypes, readOrderLines, salesOpen } from './locks';
export type { LockedEvent, OrderLine } from './locks';
export { lockOrder, releaseLapsedHolds } from './holds';

/** How often the sweeper looks for lapsed holds. D29 asks for at least once a second. */
const SWEEP_INTERVAL_MS = 200;
const KEY_PURGE_INTERVAL_MS = 60_000;

/** The orders module: orders, payments, idempotency, expiry and waitlist promotion. */
export function register(app: FastifyInstance): void {
  setWaitlistPromoter(promoteWaitlist);
  registerLoop({ name: 'order-expiry', intervalMs: SWEEP_INTERVAL_MS, run: sweepExpiredOrders });
  registerLoop({ name: 'idempotency-key-purge', intervalMs: KEY_PURGE_INTERVAL_MS, run: purgeOldIdempotencyKeys });

  // POST /api/events/{eventId}/orders
  userRoute(app, {
    method: 'POST',
    path: '/api/events/:eventId/orders',
    load: async (ctx) => {
      // Orders are only for published events; a draft or a cancelled one is a 404 for everyone.
      const event = await db.maybeOne<{ id: string }>(
        `SELECT id FROM events WHERE id = $1 AND status = 'published'`,
        [ctx.params.eventId],
      );
      if (!event) throw notFound();
      return { eventId: event.id };
    },
    body: createOrderBody,
    idempotencyKey: true,
    handler: async (ctx) => {
      const result = await createOrder(ctx.user, ctx.res.eventId, ctx.idempotencyKey, ctx.body);
      return replay(result.status, result.body);
    },
  });

  // POST /api/orders/{orderId}/pay
  userRoute(app, {
    method: 'POST',
    path: '/api/orders/:orderId/pay',
    load: (ctx) => loadVisibleOrder(ctx.user, ctx.params.orderId as string),
    authorize: (ctx) => {
      // A member of the event's org can see the order but only its buyer pays for it.
      if (!ctx.res.isBuyer) throw forbidden();
    },
    body: payBody,
    handler: async (ctx) => {
      const paid = await payOrder(ctx.res.order, ctx.user, ctx.body.card_number);
      return ok({ order: serializeOrder(paid.order), tickets: paid.tickets.map(serializeTicket) });
    },
  });

  // POST /api/orders/{orderId}/cancel
  userRoute(app, {
    method: 'POST',
    path: '/api/orders/:orderId/cancel',
    load: (ctx) => loadVisibleOrder(ctx.user, ctx.params.orderId as string),
    authorize: (ctx) => {
      if (!ctx.res.isBuyer) throw forbidden();
    },
    handler: async (ctx) => {
      const cancelled = await cancelOrder(ctx.res.order);
      return ok({ order: serializeOrder(cancelled) });
    },
  });

  // GET /api/orders/{orderId}
  userRoute(app, {
    method: 'GET',
    path: '/api/orders/:orderId',
    load: (ctx) => loadVisibleOrder(ctx.user, ctx.params.orderId as string),
    handler: async (ctx) => {
      const tickets = await ticketsOfOrder(ctx.res.order.id);
      return ok({ order: serializeOrder(ctx.res.order), tickets: tickets.map(serializeTicket) });
    },
  });

  // GET /api/me/orders
  userRoute(app, {
    method: 'GET',
    path: '/api/me/orders',
    paginated: true,
    handler: async (ctx) => {
      const rows = await listOrdersOfUser(ctx.user.id, ctx.page.after, ctx.page.limit);
      const now = new Date();
      return ok(ctx.paginate(rows, (row) => serializeOrder(row, now)));
    },
  });

  // GET /api/me/tickets
  userRoute(app, {
    method: 'GET',
    path: '/api/me/tickets',
    paginated: true,
    handler: async (ctx) => {
      const rows = await listTicketsOfHolder(ctx.user.email, ctx.page.after, ctx.page.limit);
      return ok(ctx.paginate(rows, serializeTicket));
    },
  });

  // GET /api/orgs/{orgId}/orders
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/orders',
    roles: ANY_MEMBER,
    paginated: true,
    handler: async (ctx) => {
      const rows = await listOrdersOfOrg(ctx.org.id, ctx.page.after, ctx.page.limit);
      const now = new Date();
      return ok(ctx.paginate(rows, (row) => serializeOrder(row, now)));
    },
  });
}
