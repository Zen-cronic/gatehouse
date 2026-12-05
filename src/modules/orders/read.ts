import { db } from '../../db/pool';
import type { AuthUser } from '../../http/auth';
import { findMembership } from '../../http/auth';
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
 * org they are a member of. Any other order, and an unknown id, is the same
 * 404, so nothing reveals that another tenant's order exists.
 */
export async function loadVisibleOrder(user: AuthUser, orderId: string): Promise<VisibleOrder> {
  const order = await db.maybeOne<OrderWithItemsRow>(`${ORDER_SELECT} WHERE o.id = $1`, [orderId]);
  if (!order) throw notFound();
  if (order.user_id === user.id) return { order, isBuyer: true };
  const membership = await findMembership(order.org_id, user.id);
  if (!membership) throw notFound();
  return { order, isBuyer: false };
}

/** The tickets of an order, oldest first. A pending, cancelled or expired order has none. */
export async function ticketsOfOrder(orderId: string): Promise<TicketRow[]> {
  return db.rows<TicketRow>('SELECT * FROM tickets WHERE order_id = $1 ORDER BY seq', [orderId]);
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
