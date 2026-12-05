import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { forbidden, notFound } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute, replay, userRoute } from '../../http/route';
import { loadAccess } from '../../shared/access';
import type { Access } from '../../shared/access';
import { registerLoop } from '../../shared/loops';
import { serializeOrder, serializeTicket, serializeTicketWithoutCode } from '../../shared/serializers';
import { setWaitlistPromoter } from '../../shared/stock';
import { createOrder, createOrderBody, hasStoredOrder } from './checkout';
import { sweepExpiredOrders } from './holds';
import { purgeOldIdempotencyKeys } from './idempotency';
import { cancelOrder, payBody, payOrder } from './payment';
import { promoteWaitlist, serveWaitlists } from './promoter';
import { accessSnapshot, eventTeamId, listTicketsOfBuyerOrders, mayShowCode, listOrdersOfOrg, listOrdersOfUser, listTicketsOfHolder, loadVisibleOrder, readOrderWithTickets } from './read';

// What other modules may use from this one (see docs/ARCHITECTURE.md):
// the pricing function, the idempotency helpers, the order status
// transitions, and the locks and hold release that keep stock right.
export { priceOrder, totalsOfLines } from './pricing';
export type { DiscountRule, OrderTotals, PricedLine, PricedOrder, PricingLine, UnitAmounts } from './pricing';
export { claimIdempotencyKey, requestFingerprint, storeIdempotentResponse } from './idempotency';
export type { IdempotencyClaim, IdempotencyScope, IdempotentOperation } from './idempotency';
export { canTransition, ORDER_TRANSITIONS, transitionOrder, transitionOrderOrConflict } from './state';
export type { OrderTransition } from './state';
export { lockEvent, lockEventTicketTypes, lockTicketTypes, queueOnEvent, readOrderLines, salesOpen } from './locks';
export type { LockedEvent, OrderLine } from './locks';
export { lockOrder, releaseLapsedHolds, settleLapsedHoldsOfEvent } from './holds';

/** How often the sweeper looks for lapsed holds. D29 asks for at least once a second. */
const SWEEP_INTERVAL_MS = 200;
/** How often free units are offered to people still waiting (see serveWaitlists). */
const WAITLIST_CATCH_UP_INTERVAL_MS = 1_000;
const KEY_PURGE_INTERVAL_MS = 60_000;

/** The orders module: orders, payments, idempotency, expiry and waitlist promotion. */
export function register(app: FastifyInstance): void {
  setWaitlistPromoter(promoteWaitlist);
  registerLoop({ name: 'order-expiry', intervalMs: SWEEP_INTERVAL_MS, run: sweepExpiredOrders });
  registerLoop({ name: 'waitlist-catch-up', intervalMs: WAITLIST_CATCH_UP_INTERVAL_MS, run: serveWaitlists });
  registerLoop({ name: 'idempotency-key-purge', intervalMs: KEY_PURGE_INTERVAL_MS, run: purgeOldIdempotencyKeys });

  // POST /api/events/{eventId}/orders
  userRoute(app, {
    method: 'POST',
    path: '/api/events/:eventId/orders',
    load: async (ctx) => {
      // Orders are only for published events; a draft or a cancelled one is a
      // 404 for everyone. The one exception is a request that carries the
      // key of an order its sender made here before: it goes on, so that an
      // exact repeat is answered with the stored response. With that key and
      // a different body it is a 404 from createOrder.
      const event = await db.maybeOne<{ id: string; status: string }>('SELECT id, status FROM events WHERE id = $1', [
        ctx.params.eventId,
      ]);
      if (!event) throw notFound();
      if (event.status !== 'published') {
        if (!(await hasStoredOrder(ctx.user.id, ctx.sentIdempotencyKey, event.id))) throw notFound();
      }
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
    // Nothing or {} only: a malformed body must not cancel an order.
    emptyBody: true,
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
      const { order, tickets } = await readOrderWithTickets(ctx.res, ctx.user);
      // Addendum B: after a transfer only the new holder, and the org's owners
      // and the staff who may see the event, see the ticket's code. The buyer
      // still sees the ticket and its holder_email. Who may see codes is read
      // as one snapshot (role, teams, event team).
      const view = await withTransaction(
        async (tx) => {
          const access = await accessSnapshot(tx, order.org_id, ctx.user);
          return { access, teamId: access ? await eventTeamId(order.event_id, tx) : null };
        },
        { isolation: 'repeatable read' },
      );
      const showCode = (ticket: (typeof tickets)[number]): boolean => mayShowCode(ticket, ctx.user, view.access, view.teamId);
      return ok({
        order: serializeOrder(order),
        tickets: tickets.map((ticket) => (showCode(ticket) ? serializeTicket(ticket) : serializeTicketWithoutCode(ticket))),
      });
    },
  });

  // GET /api/me/orders
  userRoute(app, {
    method: 'GET',
    path: '/api/me/orders',
    paginated: true,
    handler: async (ctx) => {
      // The orders, their tickets and the caller's access in each org are
      // read in one repeatable-read snapshot, so an order and its tickets
      // always agree and a role is never paired with teams of another moment.
      const { rows, byOrder } = await withTransaction(
        async (tx) => {
          const rows = await listOrdersOfUser(ctx.user.id, ctx.page.after, ctx.page.limit, tx);
          const tickets = await listTicketsOfBuyerOrders(
            rows.slice(0, ctx.page.limit).map((row) => row.id),
            ctx.user,
            tx,
          );
          const accessByOrg = new Map<string, Access>();
          for (const ticket of tickets) {
            if (ticket.role && !accessByOrg.has(ticket.org_id)) {
              accessByOrg.set(ticket.org_id, await loadAccess(tx, ticket.org_id, ctx.user.id, ticket.role));
            }
          }
          const byOrder = new Map<string, ReturnType<typeof serializeTicket>[]>();
          for (const { org_id, team_id, role, ...ticket } of tickets) {
            const show = mayShowCode(ticket, ctx.user, role ? (accessByOrg.get(org_id) ?? null) : null, team_id);
            const list = byOrder.get(ticket.order_id as string) ?? [];
            list.push(show ? serializeTicket(ticket) : (serializeTicketWithoutCode(ticket) as ReturnType<typeof serializeTicket>));
            byOrder.set(ticket.order_id as string, list);
          }
          return { rows, byOrder };
        },
        { isolation: 'repeatable read' },
      );
      const now = new Date();
      return ok(ctx.paginate(rows, (row) => ({ ...serializeOrder(row, now), tickets: byOrder.get(row.id) ?? [] })));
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
      const rows = await listOrdersOfOrg(ctx.access, ctx.page.after, ctx.page.limit);
      const now = new Date();
      return ok(ctx.paginate(rows, (row) => serializeOrder(row, now)));
    },
  });
}
