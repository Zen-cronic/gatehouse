import { db } from '../../db/pool';
import type { Queryable } from '../../db/pool';
import type { AuthUser } from '../../http/auth';
import { notFound } from '../../http/errors';
import { canSee, coveredEventsSql, loadAccess } from '../../shared/access';
import type { Access } from '../../shared/access';
import type { OrderWithItemsRow, Role, TicketRow } from '../../shared/rows';
import { ORDER_SELECT } from '../../shared/serializers';

export interface VisibleOrder {
  order: OrderWithItemsRow;
  /** True when the caller bought the order. Only the buyer may pay or cancel it. */
  isBuyer: boolean;
  /** The caller's access in the order's org, or null when they are not a member of it. */
  access: Access | null;
}

/**
 * "The caller may see this order", for a statement that has the order as
 * `o` and its event as `e`: they bought it (teams never hide a buyer's own
 * order, Addendum A rule 9), or they are a member of the event's org who may
 * see the event (rule 8). Uses parameter 2 for the caller and, for a member,
 * parameters 3 and 4.
 */
function visibleSql(access: Access | null): { sql: string; params: unknown[] } {
  if (!access) return { sql: 'o.user_id = $2', params: [] };
  const seen = coveredEventsSql(access, 'e.team_id', 3);
  return { sql: `(o.user_id = $2 OR ${seen.sql})`, params: seen.params };
}

/**
 * Loads an order the caller may see: their own, or one for an event they
 * may see as a member of its org. Every statement is scoped to the caller,
 * so a row of another tenant is never read; an order the caller may not see
 * and an unknown id are the same 404.
 */
export async function loadVisibleOrder(user: AuthUser, orderId: string): Promise<VisibleOrder> {
  // Which org the order is in and what the caller is there. Found only for the buyer or a member.
  const scope = await db.maybeOne<{ org_id: string; role: Role | null }>(
    `SELECT o.org_id, m.role
       FROM orders o
       LEFT JOIN memberships m ON m.org_id = o.org_id AND m.user_id = $2
      WHERE o.id = $1 AND (o.user_id = $2 OR m.user_id IS NOT NULL)`,
    [orderId, user.id],
  );
  if (!scope) throw notFound();
  const access = scope.role ? await loadAccess(db, scope.org_id, user.id, scope.role) : null;
  const visible = visibleSql(access);
  const order = await db.maybeOne<OrderWithItemsRow>(
    `${ORDER_SELECT}
       JOIN events e ON e.id = o.event_id
      WHERE o.id = $1 AND ${visible.sql}`,
    [orderId, user.id, ...visible.params],
  );
  if (!order) throw notFound();
  return { order, isBuyer: order.user_id === user.id, access };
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
 * the caller is the buyer, or still a member of the event's org who may see
 * the event, so ticket codes are never returned on the strength of a
 * membership or a team that ended before they were read; then it is a 404.
 * `visible` is what `loadVisibleOrder` returned; an order's lines and total
 * never change.
 */
export async function readOrderWithTickets(
  visible: VisibleOrder,
  user: AuthUser,
): Promise<{ order: OrderWithItemsRow; tickets: TicketRow[] }> {
  const known = visible.order;
  const allowed = visibleSql(visible.access);
  const rows = await db.rows<OrderStateAndTicket>(
    `SELECT o.status AS order_status, o.card_last4 AS order_card_last4,
            o.expires_at AS order_expires_at, o.paid_at AS order_paid_at,
            t.id, t.seq, t.order_id, t.event_id, t.ticket_type_id, t.holder_email, t.holder_name,
            t.code, t.status, t.price_cents, t.discount_cents, t.fee_cents, t.tax_cents, t.refunded_cents,
            t.seat_id, t.seat, t.checked_in_at, t.voided_at, t.refund_id, t.transfer_count, t.created_at
       FROM orders o
       JOIN events e ON e.id = o.event_id
       LEFT JOIN tickets t ON t.order_id = o.id
      WHERE o.id = $1 AND ${allowed.sql}
      ORDER BY t.seq`,
    [known.id, user.id, ...allowed.params],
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
export async function listOrdersOfUser(
  userId: string,
  after: number,
  limit: number,
  q: Queryable = db,
): Promise<OrderWithItemsRow[]> {
  return q.rows<OrderWithItemsRow>(
    `${ORDER_SELECT} WHERE o.user_id = $1 AND o.seq > $2 ORDER BY o.seq LIMIT $3`,
    [userId, after, limit + 1],
  );
}

/** A page of the orders for an org's events, oldest first. */
export async function listOrdersOfOrg(access: Access, after: number, limit: number): Promise<OrderWithItemsRow[]> {
  // Only orders of events the caller may see (Addendum A rule 8); the filter is part of the page.
  const seen = coveredEventsSql(access, 'e.team_id', 3);
  return db.rows<OrderWithItemsRow>(
    `${ORDER_SELECT}
       JOIN events e ON e.id = o.event_id
      WHERE o.org_id = $1 AND o.seq > $2 AND ${seen.sql}
      ORDER BY o.seq
      LIMIT $5`,
    [access.orgId, after, ...seen.params, limit + 1],
  );
}

/** A page of the tickets held under an email address, oldest first. */
export async function listTicketsOfHolder(email: string, after: number, limit: number): Promise<TicketRow[]> {
  return db.rows<TicketRow>(
    'SELECT * FROM tickets WHERE holder_email = $1 AND seq > $2 ORDER BY seq LIMIT $3',
    [email, after, limit + 1],
  );
}

/**
 * Whether the caller may see the code of a ticket on an order they can read
 * (Addendum B): a ticket never transferred is shown as before; after a
 * transfer only its holder, and the org's owners and the staff who may see
 * the event (Addendum A), see the code.
 */
export function mayShowCode(
  ticket: Pick<TicketRow, 'transfer_count' | 'holder_email'>,
  user: AuthUser,
  access: Access | null,
  eventTeamId: string | null,
): boolean {
  if (ticket.transfer_count === 0) return true;
  if (ticket.holder_email === user.email.toLowerCase()) return true;
  return access !== null && canSee(access, eventTeamId);
}

/**
 * The caller's access in an org as one snapshot: role and teams read in the
 * same repeatable-read transaction, so a removal that lands in between can
 * never pair an old role with an emptied team list. Null for a non-member.
 */
export async function accessSnapshot(q: Queryable, orgId: string, user: AuthUser): Promise<Access | null> {
  const member = await q.maybeOne<{ role: Role }>('SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2', [
    orgId,
    user.id,
  ]);
  return member ? loadAccess(q, orgId, user.id, member.role) : null;
}

/** The team of an event, or null. */
export async function eventTeamId(eventId: string, q: Queryable = db): Promise<string | null> {
  const row = await q.maybeOne<{ team_id: string | null }>('SELECT team_id FROM events WHERE id = $1', [eventId]);
  return row?.team_id ?? null;
}

/**
 * The tickets of the caller's own orders among the given ids, oldest first,
 * with each one's org and event team, for the buyer's order list.
 */
export async function listTicketsOfBuyerOrders(
  orderIds: readonly string[],
  user: AuthUser,
  q: Queryable = db,
): Promise<Array<TicketRow & { org_id: string; team_id: string | null; role: Role | null }>> {
  if (orderIds.length === 0) return [];
  return q.rows<TicketRow & { org_id: string; team_id: string | null; role: Role | null }>(
    `SELECT t.*, o.org_id, e.team_id, m.role
       FROM tickets t
       JOIN orders o ON o.id = t.order_id
       JOIN events e ON e.id = t.event_id
       LEFT JOIN memberships m ON m.org_id = o.org_id AND m.user_id = $2
      WHERE t.order_id = ANY ($1::uuid[]) AND o.user_id = $2
      ORDER BY t.seq`,
    [orderIds, user.id],
  );
}
