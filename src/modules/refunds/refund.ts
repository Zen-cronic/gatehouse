import { withTransaction } from '../../db/tx';
import { conflict, forbidden, notFound, validationError } from '../../http/errors';
import { v } from '../../http/validate';
import { isUuid, newId } from '../../shared/ids';
import { canSee, lockAccess, mayHandleMoney } from '../../shared/access';
import type { OrderWithItemsRow, TicketStatus } from '../../shared/rows';
import { ORDER_SELECT, serializeOrder, serializeRefund } from '../../shared/serializers';
import { releaseStock } from '../../shared/stock';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import {
  claimIdempotencyKey,
  lockEvent,
  lockOrder,
  lockTicketTypes,
  readOrderLines,
  requestFingerprint,
  storeIdempotentResponse,
  transitionOrderOrConflict,
} from '../orders';
import { refundForTickets } from './amounts';
import type { TicketAmounts } from './amounts';
import { insertRefunds, unitsByTicketType, voidTickets, writeRefundEntries } from './void-tickets';

// The refund route: POST /api/orgs/{orgId}/orders/{orderId}/refunds.

const NOT_REFUNDABLE = 'Only a paid or partially refunded order can be refunded';

const ticketIdList = v.array(v.string({ max: 100 }), { min: 1, max: 100_000 });

/**
 * `ticket_ids` is a list of at least one string, with no id named twice
 * (ids compare without regard to letter case). Those are faults of the
 * body's shape: 400 before the order is looked at (D31). Whether each id is
 * a ticket of the order is checked later, for an order that has tickets. An id is
 * at most 100 characters; one request can name every ticket a 1 MB body has
 * room for. The ids are returned lower-cased, in the order given.
 */
export const refundBody = v.object({
  ticket_ids: v.custom<string[]>((value, reject) => {
    const ids = ticketIdList.parse(value, 'ticket_ids').map((id) => id.toLowerCase());
    if (new Set(ids).size !== ids.length) reject('names a ticket more than once');
    return ids;
  }),
});

export interface RefundRequest {
  orgId: string;
  /** The order named in the path. The pipeline has checked that it belongs to the org. */
  orderId: string;
  /** The order's event. An order never moves to another event. */
  eventId: string;
  userId: string;
  idempotencyKey: string;
  /** As `refundBody` returns them: lower-cased, at least one, none repeated. */
  ticketIds: string[];
}

export interface RefundResult {
  status: number;
  body: unknown;
}

interface LockedTicket extends TicketAmounts {
  id: string;
  status: TicketStatus;
  ticket_type_id: string;
}

/**
 * Refunds tickets of one order in one transaction. The body's shape,
 * an empty list and a repeated id included, was refused with a 400 before
 * this is called (`refundBody`). Then, in order (D1, D31):
 *
 *   1. the caller's access is read again and locked (`lockAccess`): no
 *      longer a member of the org is 404, and the role and teams it returns
 *      cannot change until this transaction ends
 *   2. the idempotency key is claimed
 *   3. the event is locked (shared) and its team read under that lock, so
 *      the event cannot be moved to another team meanwhile. The caller must
 *      still see the event (404) and still be an owner or lead it (403)
 *   3a. the same request seen before is answered with its stored response,
 *      whatever has happened to the order since
 *   3b. the rest of the locks, in the orders module's order: the order's
 *      ticket types in ascending id, the order row. Everything below is read
 *      after these locks are held.
 *   3c. an order that has no tickets at all (`pending`, `cancelled`,
 *      `expired`): 409 `invalid_order_state`, whatever the list names. No
 *      list could be valid for it, so its state answers first.
 *   4. a ticket that is not part of this order: 400
 *   5. a key that was used for a different request: 409 `idempotency_conflict`
 *   6. the order must be `paid` or `partially_refunded`: 409
 *      `invalid_order_state` (here that is a `refunded` order)
 *   7. the tickets in the order given; the first one that is void decides
 *      409 `already_refunded`, the first checked in 409 `ticket_checked_in`
 *   8. the work: one refund row for the tickets' price paid and tax (fees
 *      are kept), the tickets made void with what each was paid back, the order's new
 *      status, the stock given back (to the waitlist first), one `refund`
 *      ledger entry, `order.refunded`, and the stored response
 *
 * Any failure rolls everything back, the key included, so nothing is
 * refunded and a failed request does not use up its key.
 */
export async function refundTickets(request: RefundRequest): Promise<RefundResult> {
  // Lower-cased, at least one, none repeated: the body schema has seen to that.
  const ticketIds = request.ticketIds;
  const scope = { userId: request.userId, operation: 'refund' as const, key: request.idempotencyKey };
  const fingerprint = requestFingerprint(`POST /api/orgs/${request.orgId}/orders/${request.orderId}/refunds`, {
    ticket_ids: [...ticketIds].sort(),
  });

  return withTransaction(async (tx): Promise<RefundResult> => {
    const access = await lockAccess(tx, request.orgId, request.userId);

    const claim = await claimIdempotencyKey(tx, { ...scope, fingerprint });

    // The right to refund is decided on the event's team as it is now. The
    // route decided it once before the body was read; a caller who was
    // removed from the org or from a team, or whose event was moved, since
    // then is refused here, a replay included.
    await lockEvent(tx, request.eventId);
    const event = await tx.maybeOne<{ team_id: string | null }>(
      'SELECT team_id FROM events WHERE id = $1 AND org_id = $2',
      [request.eventId, request.orgId],
    );
    if (!event || !canSee(access, event.team_id)) throw notFound();
    if (!mayHandleMoney(access, event.team_id)) throw forbidden();
    if (claim.kind === 'replay') return { status: claim.status, body: claim.body };

    const lines = await readOrderLines(tx, request.orderId);
    await lockTicketTypes(tx, lines.map((line) => line.ticket_type_id));
    const order = await lockOrder(tx, request.orderId);
    if (!order || order.org_id !== request.orgId || order.event_id !== request.eventId) throw notFound();

    // An order that was never paid has no tickets, so every list would fail
    // the next check and the state's 409 could never be reached for it (D31).
    if (order.status === 'pending' || order.status === 'cancelled' || order.status === 'expired') {
      throw conflict('invalid_order_state', NOT_REFUNDABLE);
    }

    if (!ticketIds.every((id) => isUuid(id))) throw validationError('ticket_ids names a ticket that is not part of this order');

    // The rows are locked, so a check-in running now is either seen here or
    // waits and then finds the ticket void.
    const found = await tx.rows<LockedTicket>(
      `SELECT id, status, ticket_type_id, price_cents, discount_cents, fee_cents, tax_cents
         FROM tickets
        WHERE order_id = $1 AND id = ANY ($2::uuid[])
        ORDER BY id
          FOR UPDATE`,
      [order.id, ticketIds],
    );
    if (found.length !== ticketIds.length) throw validationError('ticket_ids names a ticket that is not part of this order');
    if (claim.kind === 'conflict') {
      throw conflict('idempotency_conflict', 'This Idempotency-Key was used for a different request');
    }
    if (order.status !== 'paid' && order.status !== 'partially_refunded') {
      throw conflict('invalid_order_state', NOT_REFUNDABLE);
    }
    const byId = new Map(found.map((ticket) => [ticket.id, ticket]));
    const tickets = ticketIds.map((id) => byId.get(id) as LockedTicket);
    for (const ticket of tickets) {
      if (ticket.status === 'void') throw conflict('already_refunded', 'A ticket in ticket_ids is already void');
      if (ticket.status === 'checked_in') throw conflict('ticket_checked_in', 'A ticket in ticket_ids is checked in');
    }

    const newRefund = {
      id: newId(),
      orderId: order.id,
      ticketIds,
      // A refund returns each ticket's price paid and tax; the fees are kept (Addendum B).
      ...refundForTickets(tickets, 'refund'),
    };
    const [refund] = await insertRefunds(tx, { orgId: order.org_id, reason: 'refund' }, [newRefund]);
    if (!refund) throw new Error('The refund row was not written');
    await voidTickets(
      tx,
      'refund',
      ticketIds.map((ticketId) => ({ ticketId, refundId: newRefund.id })),
      [newRefund],
    );

    const live = await tx.one<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM tickets WHERE order_id = $1 AND status <> 'void'`,
      [order.id],
    );
    const status = live.count === 0 ? 'refunded' : 'partially_refunded';
    if (status !== order.status) {
      await transitionOrderOrConflict(tx, { orderId: order.id, from: order.status, to: status });
    }

    // Each voided ticket frees one sold unit; the waitlist is served first.
    for (const release of unitsByTicketType(tickets.map((ticket) => ticket.ticket_type_id))) {
      await releaseStock(tx, { ticketTypeId: release.ticketTypeId, units: release.units, from: 'sold' });
    }
    await writeRefundEntries(tx, [refund.id]);

    const updated = await tx.one<OrderWithItemsRow>(`${ORDER_SELECT} WHERE o.id = $1`, [order.id]);
    const body = { refund: serializeRefund(refund), order: serializeOrder(updated) };
    await enqueueWebhookEvent(tx, { orgId: order.org_id, eventId: order.event_id, type: 'order.refunded', data: body });
    await storeIdempotentResponse(tx, scope, 201, body, refund.id);
    return { status: 201, body };
  });
}
