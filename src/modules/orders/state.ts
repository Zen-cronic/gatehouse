import type { Tx } from '../../db/pool';
import { conflict } from '../../http/errors';
import type { OrderItemRow, OrderRow, OrderStatus, OrderWithItemsRow } from '../../shared/rows';
import type { OrderTotals } from './pricing';

// Order statuses. An order is born `pending` (with a hold) or `paid` (a free
// order, D24) through `insertOrder`, and after that its status changes only
// through `transitionOrder`, which knows which changes are allowed:
//
//   pending             paid | cancelled | expired
//   paid                partially_refunded | refunded
//   partially_refunded  refunded
//   cancelled, expired, refunded: final
//
// No other statement in the code base writes `orders.status`.

export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending: ['paid', 'cancelled', 'expired'],
  paid: ['partially_refunded', 'refunded'],
  partially_refunded: ['refunded'],
  cancelled: [],
  expired: [],
  refunded: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

export const ORDER_COLUMNS = `id, seq, user_id, event_id, org_id, status,
  subtotal_cents, discount_cents, fees_cents, tax_cents, total_cents,
  expires_at, card_last4, source, paid_at, created_at`;

export interface OrderTransition {
  orderId: string;
  /** The status the caller read while holding the row lock. */
  from: OrderStatus;
  to: OrderStatus;
  /**
   * Required for a change from `pending`, and only allowed there. 'live'
   * requires the hold not to have lapsed (paying, cancelling by the buyer);
   * 'lapsed' requires that it has (expiring); 'any' takes the order either
   * way (an event cancellation cancels every pending order). The comparison
   * is made by the database clock at the moment of the change.
   */
  hold?: 'live' | 'lapsed' | 'any';
  /** Set when the order is paid by card. */
  cardLast4?: string;
}

/**
 * Changes an order's status, if the change is allowed and the order is
 * still in `from`. Returns the updated row, or null when the order was not
 * in `from` any more or its hold did not meet `hold` (the caller answers 409
 * `invalid_order_state`). Lock the row first (`SELECT ... FOR UPDATE`).
 *
 * A change that the table above does not allow is a programming error and
 * throws.
 */
export async function transitionOrder(tx: Tx, change: OrderTransition): Promise<OrderRow | null> {
  if (!canTransition(change.from, change.to)) {
    throw new Error(`An order cannot go from ${change.from} to ${change.to}`);
  }
  if (change.hold !== undefined && change.from !== 'pending') {
    throw new Error('Only a pending order has a hold');
  }
  if (change.from === 'pending' && change.hold === undefined) {
    throw new Error('A change from pending must say which hold state it accepts');
  }
  const holdCheck =
    change.hold === 'live'
      ? 'AND expires_at > statement_timestamp()'
      : change.hold === 'lapsed'
        ? 'AND expires_at <= statement_timestamp()'
        : '';
  const update = `UPDATE orders
        SET status = $3,
            card_last4 = COALESCE($4, card_last4),
            paid_at = CASE WHEN $3 = 'paid' THEN statement_timestamp() ELSE paid_at END
      WHERE id = $1 AND status = $2 ${holdCheck}
      RETURNING ${ORDER_COLUMNS}`;
  const params = [change.orderId, change.from, change.to, change.cardLast4 ?? null];
  // An order that expires or is cancelled before it is paid gives back its
  // promo code redemption (Addendum B), in the statement that changes its
  // status, so the two can never disagree. Every way out of `pending`
  // without payment comes through here: the buyer's cancel, an expiry at
  // request time, the sweeper and an event cancellation. A refund is a
  // change from `paid` and never releases a redemption.
  if (change.from === 'pending' && (change.to === 'cancelled' || change.to === 'expired')) {
    return tx.maybeOne<OrderRow>(
      `WITH changed AS (${update}),
            released AS (
              UPDATE promo_redemptions
                 SET released_at = statement_timestamp()
               WHERE order_id IN (SELECT id FROM changed) AND released_at IS NULL
            )
       SELECT ${ORDER_COLUMNS} FROM changed`,
      params,
    );
  }
  return tx.maybeOne<OrderRow>(update, params);
}

/** Like `transitionOrder`, but a refused change is 409 `invalid_order_state`. */
export async function transitionOrderOrConflict(tx: Tx, change: OrderTransition): Promise<OrderRow> {
  const row = await transitionOrder(tx, change);
  if (!row) throw conflict('invalid_order_state', 'The order is not in a state that allows this');
  return row;
}

export interface NewOrder {
  userId: string;
  eventId: string;
  orgId: string;
  /** `pending` with a hold, or `paid` for a free order (D24). */
  status: 'pending' | 'paid';
  /** The five totals from the pricing function (B1). They never change afterwards. */
  totals: OrderTotals;
  /** Length of the hold. Required for `pending`, ignored for `paid`. */
  holdSeconds: number;
  source: 'checkout' | 'waitlist';
  items: OrderItemRow[];
}

/**
 * Inserts an order and its lines. The only way an order row comes into
 * being. The stock for the lines must already be reserved in this
 * transaction.
 *
 * `expires_at` is kept in whole seconds, so the end of the hold is rounded
 * up: a hold lasts at least `holdSeconds` and less than one second more,
 * never less than what was configured.
 */
export async function insertOrder(tx: Tx, order: NewOrder): Promise<OrderWithItemsRow> {
  const totals = order.totals;
  if (order.status === 'paid' && totals.totalCents !== 0) {
    throw new Error('Only a free order is created paid');
  }
  const pending = order.status === 'pending';
  const row = await tx.one<OrderRow>(
    `INSERT INTO orders (user_id, event_id, org_id, status, total_cents, expires_at, source, paid_at,
                         subtotal_cents, discount_cents, fees_cents, tax_cents)
     VALUES ($1, $2, $3, $4, $5,
             CASE WHEN $6
                  THEN to_timestamp(ceil(extract(epoch FROM statement_timestamp()) + $7::numeric))
                  ELSE NULL END,
             $8,
             CASE WHEN $6 THEN NULL ELSE statement_timestamp() END,
             $9, $10, $11, $12)
     RETURNING ${ORDER_COLUMNS}`,
    [
      order.userId,
      order.eventId,
      order.orgId,
      order.status,
      totals.totalCents,
      pending,
      order.holdSeconds,
      order.source,
      totals.subtotalCents,
      totals.discountCents,
      totals.feesCents,
      totals.taxCents,
    ],
  );
  const items = [...order.items].sort((a, b) => (a.ticket_type_id < b.ticket_type_id ? -1 : 1));
  await tx.query(
    `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents,
                              unit_discount_cents, unit_fee_cents, unit_tax_cents)
     SELECT $1, t.ticket_type_id, t.quantity, t.unit_price_cents, t.unit_discount_cents, t.unit_fee_cents, t.unit_tax_cents
       FROM unnest($2::uuid[], $3::int[], $4::int[], $5::int[], $6::int[], $7::int[])
            AS t (ticket_type_id, quantity, unit_price_cents, unit_discount_cents, unit_fee_cents, unit_tax_cents)`,
    [
      row.id,
      items.map((item) => item.ticket_type_id),
      items.map((item) => item.quantity),
      items.map((item) => item.unit_price_cents),
      items.map((item) => item.unit_discount_cents),
      items.map((item) => item.unit_fee_cents),
      items.map((item) => item.unit_tax_cents),
    ],
  );
  return { ...row, items };
}
