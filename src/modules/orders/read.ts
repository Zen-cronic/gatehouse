import { db } from '../../db/pool';
import type { AuthUser } from '../../http/auth';
import { notFound } from '../../http/errors';
import type { OrderWithItemsRow, TicketRow } from '../../shared/rows';
import { ORDER_SELECT } from '../../shared/serializers';

export interface VisibleOrder {
  order: OrderWithItemsRow;
  /** True when the caller bought the order. Only the buyer may pay or cancel it. */
  isBuyer: boolean;
}

/**
 * Loads an order the caller may see: their own, or one for an event of an
 * org they are a member of. The statement itself is scoped to the caller, so
 * a row of another tenant is never read; that order and an unknown id are the
 * same 404.
 */
export async function loadVisibleOrder(user: AuthUser, orderId: string): Promise<VisibleOrder> {
  const order = await db.maybeOne<OrderWithItemsRow>(
    `${ORDER_SELECT}
      WHERE o.id = $1
        AND (o.user_id = $2
             OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = o.org_id AND m.user_id = $2))`,
    [orderId, user.id],
  );
  if (!order) throw notFound();
  return { order, isBuyer: order.user_id === user.id };
}

interface OrderStateAndTicket extends Partial<TicketRow> {
  order_status: OrderWithItemsRow['status'];
  order_card_last4: string | null;
  order_expires_at: Date | null;
  order_paid_at: Date | null;
}

/**
 * The order's current state and its tickets (oldest first), read in one
 * statement and so from one snapshot: a payment or a refund that commits
 * while the order is being read can never show up in the tickets but not in
 * the status, or the other way round. The same statement checks again that
 * the caller is the buyer or still a member of the event's org, so ticket
 * codes are never returned on the strength of a membership that ended
 * before they were read; then it is a 404. `known` is the row the access
 * check loaded; its lines and total never change.
 */
export async function readOrderWithTickets(
  known: OrderWithItemsRow,
  user: AuthUser,
): Promise<{ order: OrderWithItemsRow; tickets: TicketRow[] }> {
  const rows = await db.rows<OrderStateAndTicket>(
    `SELECT o.status AS order_status, o.card_last4 AS order_card_last4,
            o.expires_at AS order_expires_at, o.paid_at AS order_paid_at,
            t.id, t.seq, t.order_id, t.event_id, t.ticket_type_id, t.holder_email, t.holder_name,
            t.code, t.status, t.price_cents, t.checked_in_at, t.voided_at, t.refund_id, t.created_at
       FROM orders o
       LEFT JOIN tickets t ON t.order_id = o.id
      WHERE o.id = $1
        AND (o.user_id = $2
             OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = o.org_id AND m.user_id = $2))
      ORDER BY t.seq`,
    [known.id, user.id],
  );
  const first = rows[0];
  if (!first) throw notFound();
  const order: OrderWithItemsRow = {
    ...known,
    status: first.order_status,
    card_last4: first.order_card_last4,
    expires_at: first.order_expires_at,
    paid_at: first.order_paid_at,
  };
  const tickets: TicketRow[] = [];
  for (const row of rows) {
    if (row.id === null || row.id === undefined) continue;
    const { order_status, order_card_last4, order_expires_at, order_paid_at, ...ticket } = row;
    tickets.push(ticket as TicketRow);
  }
  return { order, tickets };
}

// The lists below are one statement each, on an index that starts with the
// scope column and ends with seq, so a page costs the same on a large org.

/** A page of the caller's own orders, oldest first. */
export async function listOrdersOfUser(userId: string, after: number, limit: number): Promise<OrderWithItemsRow[]> {
  return db.rows<OrderWithItemsRow>(
    `${ORDER_SELECT} WHERE o.user_id = $1 AND o.seq > $2 ORDER BY o.seq LIMIT $3`,
    [userId, after, limit + 1],
  );
}

/** A page of the orders for an org's events, oldest first. */
export async function listOrdersOfOrg(orgId: string, after: number, limit: number): Promise<OrderWithItemsRow[]> {
  return db.rows<OrderWithItemsRow>(
    `${ORDER_SELECT} WHERE o.org_id = $1 AND o.seq > $2 ORDER BY o.seq LIMIT $3`,
    [orgId, after, limit + 1],
  );
}

/** A page of the tickets held under an email address, oldest first. */
export async function listTicketsOfHolder(email: string, after: number, limit: number): Promise<TicketRow[]> {
  return db.rows<TicketRow>(
    'SELECT * FROM tickets WHERE holder_email = $1 AND seq > $2 ORDER BY seq LIMIT $3',
    [email, after, limit + 1],
  );
}
