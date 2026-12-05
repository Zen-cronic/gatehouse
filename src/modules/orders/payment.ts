import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import type { AuthUser } from '../../http/auth';
import { badRequest, conflict, paymentDeclined } from '../../http/errors';
import { v } from '../../http/validate';
import type { OrderWithItemsRow, TicketRow } from '../../shared/rows';
import { serializeOrder } from '../../shared/serializers';
import { commitHeldStock } from '../../shared/stock';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { expireLockedOrder, lockOrder, releaseHeldLines } from './holds';
import { recordPayment } from './ledger';
import { lockEvent, lockTicketTypes, readOrderLines } from './locks';
import { transitionOrder } from './state';
import { issueTickets } from './tickets';

// The mock payment provider (D28). Only these two values, sent as JSON
// strings, are cards. The card number is compared here, inside the body
// schema, and never leaves it: handlers see only the outcome, the order
// keeps only the last four digits of the card that paid, and nothing is
// logged.

const APPROVED_CARD = '4242424242424242';
const DECLINED_CARD = '4000000000000002';
const APPROVED_CARD_LAST4 = APPROVED_CARD.slice(-4);

export type CardOutcome = 'approved' | 'declined' | 'invalid';

/**
 * The body of the pay route. `card_number` must be present (a body without
 * it is 400 `validation_error`); any value other than the two cards as
 * strings is reported as 'invalid' and answered 400 `invalid_card`.
 */
export const payBody = v.object({
  card_number: v.custom<CardOutcome>((value) => {
    if (value === APPROVED_CARD) return 'approved';
    if (value === DECLINED_CARD) return 'declined';
    return 'invalid';
  }),
});

function invalidState(): never {
  throw conflict('invalid_order_state', 'The order cannot be paid or cancelled in its current state');
}

export interface PaidOrder {
  order: OrderWithItemsRow;
  tickets: TicketRow[];
}

/**
 * Pays a pending order. The checks follow D1: the card value (400), then
 * the order's state (409), and the decline (402) only when everything else
 * passes.
 *
 * The order row is locked for the change from `pending` to `paid`, and the
 * tickets, the ledger entry and `order.paid` are written in that same
 * transaction. Parallel requests therefore charge once and issue tickets
 * once: the others find the order paid and get 409 `invalid_order_state`.
 */
export async function payOrder(known: OrderWithItemsRow, buyer: AuthUser, card: CardOutcome): Promise<PaidOrder> {
  if (card === 'invalid') throw badRequest('invalid_card', 'card_number is not a card this API accepts');
  // A status other than pending is final for paying; no lock is needed to say so.
  if (known.status !== 'pending') invalidState();

  if (card === 'declined') {
    const payable = await db.maybeOne(
      `SELECT 1
         FROM orders o
         JOIN events e ON e.id = o.event_id
        WHERE o.id = $1 AND o.status = 'pending' AND o.expires_at > statement_timestamp()
          AND e.status <> 'cancelled'`,
      [known.id],
    );
    if (!payable) invalidState();
    // The order stays pending and its hold is unchanged.
    throw paymentDeclined();
  }

  const paid = await withTransaction(async (tx): Promise<PaidOrder | null> => {
    const event = await lockEvent(tx, known.event_id);
    // Nothing is sold for a cancelled event, even in the moment before its
    // pending orders are cancelled.
    if (!event || event.status === 'cancelled') return null;
    const lines = await readOrderLines(tx, known.id);
    await lockTicketTypes(tx, lines.map((line) => line.ticket_type_id));
    const locked = await lockOrder(tx, known.id);
    if (!locked || locked.status !== 'pending') return null;
    const row = await transitionOrder(tx, {
      orderId: known.id,
      from: 'pending',
      to: 'paid',
      hold: 'live',
      cardLast4: APPROVED_CARD_LAST4,
    });
    if (!row) {
      // The hold lapsed. Release it now instead of waiting for the sweeper.
      await expireLockedOrder(tx, known.id, lines);
      return null;
    }
    for (const line of lines) {
      await commitHeldStock(tx, line.ticket_type_id, line.quantity);
    }
    const order: OrderWithItemsRow = { ...row, items: known.items };
    const tickets = await issueTickets(tx, order, { email: buyer.email, name: buyer.name });
    await recordPayment(tx, order);
    await enqueueWebhookEvent(tx, { orgId: order.org_id, eventId: order.event_id, type: 'order.paid', data: { order: serializeOrder(order) } });
    return { order, tickets };
  });
  if (!paid) invalidState();
  return paid;
}

/**
 * Cancels a pending order and releases its stock at once (to the waitlist
 * first). Anything but a pending order with a live hold is 409
 * `invalid_order_state`.
 */
export async function cancelOrder(known: OrderWithItemsRow): Promise<OrderWithItemsRow> {
  if (known.status !== 'pending') invalidState();
  const cancelled = await withTransaction(async (tx): Promise<OrderWithItemsRow | null> => {
    await lockEvent(tx, known.event_id);
    const lines = await readOrderLines(tx, known.id);
    await lockTicketTypes(tx, lines.map((line) => line.ticket_type_id));
    const locked = await lockOrder(tx, known.id);
    if (!locked || locked.status !== 'pending') return null;
    const row = await transitionOrder(tx, { orderId: known.id, from: 'pending', to: 'cancelled', hold: 'live' });
    if (!row) {
      await expireLockedOrder(tx, known.id, lines);
      return null;
    }
    await releaseHeldLines(tx, lines);
    return { ...row, items: known.items };
  });
  if (!cancelled) invalidState();
  return cancelled;
}
