import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, forbidden, notFound, validationError } from '../../http/errors';
import { v } from '../../http/validate';
import { isUuid, newId } from '../../shared/ids';
import type { OrderWithItemsRow, Role, TicketStatus } from '../../shared/rows';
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
import { insertRefunds, sumCents, unitsByTicketType, voidTickets, writeRefundEntries } from './void-tickets';

// The refund route: POST /api/orgs/{orgId}/orders/{orderId}/refunds.

const ticketIdList = v.array(v.string({ max: 100 }), { min: 1, max: 100_000 });

/**
 * `ticket_ids` is a list of at least one string, with no id named twice
 * (ids compare without regard to letter case). Those are faults of the
 * body's shape: 400 before the order is looked at (D31). Whether each id is
 * a ticket of the order is checked later, after the order's state. An id is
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

interface LockedTicket {
  id: string;
  status: TicketStatus;
  ticket_type_id: string;
  price_cents: number;
}

/**
 * The caller must be an owner of the org at the moment the refund is
 * written, not only when the request arrived. The shared lock on the
 * membership row orders this refund against a removal or a role change: one
 * that committed first is seen here, one that comes later waits.
 */
async function requireOwnerNow(tx: Tx, orgId: string, userId: string): Promise<void> {
  const member = await tx.maybeOne<{ role: Role }>(
    'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 FOR SHARE',
    [orgId, userId],
  );
  if (!member) throw notFound();
  if (member.role !== 'owner') throw forbidden();
}

/**
 * Refunds tickets of one order in one transaction. The body's shape,
 * an empty list and a repeated id included, was refused with a 400 before
 * this is called (`refundBody`). Then, in order (D1, D31):
 *
 *   1. the caller is still an owner of the org
 *   2. the idempotency key is claimed; the same request seen before is
 *      answered with its stored response, whatever has happened since
 *   3. locks, in the orders module's order: the event (shared), the order's
 *      ticket types in ascending id, the order row. Everything below is read
 *      after these locks are held.
 *   4. the order must be `paid` or `partially_refunded`: 409 `invalid_order_state`
 *   5. a ticket that is not part of this order: 400
 *   6. a key that was used for a different request: 409 `idempotency_conflict`
 *   7. the tickets in the order given; the first one that is void decides
 *      409 `already_refunded`, the first checked in 409 `ticket_checked_in`
 *   8. the work: one refund row, the tickets made void, the order's new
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
    await requireOwnerNow(tx, request.orgId, request.userId);

    const claim = await claimIdempotencyKey(tx, { ...scope, fingerprint });
    if (claim.kind === 'replay') return { status: claim.status, body: claim.body };

    await lockEvent(tx, request.eventId);
    const lines = await readOrderLines(tx, request.orderId);
    await lockTicketTypes(tx, lines.map((line) => line.ticket_type_id));
    const order = await lockOrder(tx, request.orderId);
    if (!order || order.org_id !== request.orgId) throw notFound();

    if (order.status !== 'paid' && order.status !== 'partially_refunded') {
      throw conflict('invalid_order_state', 'Only a paid or partially refunded order can be refunded');
    }
    if (!ticketIds.every((id) => isUuid(id))) throw validationError('ticket_ids names a ticket that is not part of this order');

    // The rows are locked, so a check-in running now is either seen here or
    // waits and then finds the ticket void.
    const found = await tx.rows<LockedTicket>(
      `SELECT id, status, ticket_type_id, price_cents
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
      amountCents: sumCents(tickets.map((ticket) => ticket.price_cents)),
    };
    const [refund] = await insertRefunds(tx, { orgId: order.org_id, reason: 'refund' }, [newRefund]);
    if (!refund) throw new Error('The refund row was not written');
    await voidTickets(
      tx,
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
