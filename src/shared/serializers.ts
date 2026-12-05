import type {
  DeliveryAttemptRow,
  EventRow,
  LedgerEntryRow,
  OrderStatus,
  OrderWithItemsRow,
  OrgRow,
  RefundRow,
  Role,
  TeamRole,
  TeamRow,
  TicketRow,
  TicketTypeRow,
  UserRow,
  WebhookRow,
} from './rows';
import { toIso, toIsoRequired } from './time';

// Row to JSON, one function per object in DECISIONS.md "Shapes". Every module
// returns objects through these, so a shape is defined in exactly one place.
// A serializer names each field it returns; it never spreads a row, so a new
// column (a password hash, a secret) cannot leak into a response.

export function serializeUser(row: Pick<UserRow, 'id' | 'email' | 'name' | 'created_at'>) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    created_at: toIsoRequired(row.created_at),
  };
}

export function serializeOrg(row: Pick<OrgRow, 'id' | 'name' | 'slug' | 'created_at'>) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    created_at: toIsoRequired(row.created_at),
  };
}

/** An item of GET /api/orgs: the org fields plus the caller's role (D14). */
export function serializeOrgWithRole(row: Pick<OrgRow, 'id' | 'name' | 'slug' | 'created_at'> & { role: Role }) {
  return { ...serializeOrg(row), role: row.role };
}

/** A member item: `{user, role}`. */
export function serializeMember(user: Pick<UserRow, 'id' | 'email' | 'name' | 'created_at'>, role: Role) {
  return { user: serializeUser(user), role };
}

/** A team (A15): `{id, name, parent_team_id, created_at}`. */
export function serializeTeam(row: TeamRow) {
  return {
    id: row.id,
    name: row.name,
    parent_team_id: row.parent_team_id,
    created_at: toIsoRequired(row.created_at),
  };
}

/** A team member item (A15): `{user, role}`, with the same user object as an org member item. */
export function serializeTeamMember(user: Pick<UserRow, 'id' | 'email' | 'name' | 'created_at'>, role: TeamRole) {
  return { user: serializeUser(user), role };
}

export function coverUrl(eventId: string): string {
  return `/api/events/${eventId}/cover`;
}

export function serializeEvent(row: EventRow) {
  return {
    id: row.id,
    org_id: row.org_id,
    title: row.title,
    description: row.description,
    timezone: row.timezone,
    // Local times are stored and returned exactly as they were sent (D18).
    starts_at_local: row.starts_at_local,
    ends_at_local: row.ends_at_local,
    starts_at: toIsoRequired(row.starts_at),
    ends_at: toIsoRequired(row.ends_at),
    status: row.status,
    cover_url: row.has_cover ? coverUrl(row.id) : null,
    // The team the event belongs to, or null (Addendum A). On every event object.
    team_id: row.team_id ?? null,
    // The tax rate in basis points (Addendum B). On every event object, public ones included.
    tax_rate_bps: row.tax_rate_bps ?? 0,
    created_at: toIsoRequired(row.created_at),
  };
}

/** Units still on sale: quantity minus units sold and units held by pending orders. */
export function remainingStock(row: Pick<TicketTypeRow, 'quantity' | 'held' | 'sold'>): number {
  return Math.max(0, row.quantity - row.held - row.sold);
}

export function serializeTicketType(row: TicketTypeRow) {
  return {
    id: row.id,
    event_id: row.event_id,
    name: row.name,
    price_cents: row.price_cents,
    // The service fee per ticket (Addendum B). On every ticket type object, public ones included.
    fee_cents: row.fee_cents ?? 0,
    quantity: row.quantity,
    max_per_order: row.max_per_order,
    sales_start: toIso(row.sales_start),
    sales_end: toIso(row.sales_end),
    remaining: remainingStock(row),
    // True for a ticket type sold by named seat (Addendum B). On every ticket type object.
    seated: row.seated ?? false,
    created_at: toIsoRequired(row.created_at),
  };
}

/**
 * The status to show for an order. A pending order whose hold has lapsed is
 * already `expired` for every caller, even before the sweeper has updated
 * the row (D29).
 */
export function effectiveOrderStatus(
  row: Pick<OrderWithItemsRow, 'status' | 'expires_at'>,
  now: Date = new Date(),
): OrderStatus {
  if (row.status === 'pending' && row.expires_at !== null && row.expires_at.getTime() <= now.getTime()) {
    return 'expired';
  }
  return row.status;
}

/**
 * SQL that reads orders with their items in one statement. Use it as
 * `${ORDER_SELECT} WHERE o.id = $1`; rows are `OrderWithItemsRow`.
 */
export const ORDER_SELECT = `
  SELECT o.id, o.seq, o.user_id, o.event_id, o.org_id, o.status,
         o.subtotal_cents, o.discount_cents, o.fees_cents, o.tax_cents, o.total_cents,
         o.expires_at, o.card_last4, o.source, o.paid_at, o.created_at,
         (SELECT json_agg(json_build_object(
                    'ticket_type_id', i.ticket_type_id,
                    'quantity', i.quantity,
                    'unit_price_cents', i.unit_price_cents,
                    'unit_discount_cents', i.unit_discount_cents,
                    'unit_fee_cents', i.unit_fee_cents,
                    'unit_tax_cents', i.unit_tax_cents,
                    'seats', (SELECT json_agg(s.label ORDER BY s.position)
                                FROM order_seats os
                                JOIN seats s ON s.id = os.seat_id
                               WHERE os.order_id = i.order_id AND os.ticket_type_id = i.ticket_type_id))
                  ORDER BY i.ticket_type_id)
            FROM order_items i
           WHERE i.order_id = o.id) AS items
    FROM orders o`;

export function serializeOrder(row: OrderWithItemsRow, now: Date = new Date()) {
  return {
    id: row.id,
    user_id: row.user_id,
    event_id: row.event_id,
    status: effectiveOrderStatus(row, now),
    items: (row.items ?? []).map((item) => ({
      ticket_type_id: item.ticket_type_id,
      quantity: item.quantity,
      unit_price_cents: item.unit_price_cents,
      // Only on a line for a seated ticket type: its seats, as created.
      ...(item.seats && item.seats.length > 0 ? { seats: item.seats } : {}),
    })),
    // Addendum B: each is the sum over the order's tickets, fixed when the
    // order was created. total = subtotal - discount + fees + tax.
    subtotal_cents: row.subtotal_cents,
    discount_cents: row.discount_cents,
    fees_cents: row.fees_cents,
    tax_cents: row.tax_cents,
    total_cents: row.total_cents,
    expires_at: toIso(row.expires_at),
    card_last4: row.card_last4,
    created_at: toIsoRequired(row.created_at),
  };
}

export type SerializedTicket = ReturnType<typeof serializeTicket>;

/**
 * What a ticket cost (Addendum B), fixed when its order was created:
 * `price_paid_cents` is the price after any promo discount, and
 * `refunded_cents` is what was paid back for a void ticket (null until it is
 * void). `price_cents` stays the ticket type's price at order time.
 */
function ticketAmounts(row: Pick<TicketRow, 'price_cents' | 'discount_cents' | 'fee_cents' | 'tax_cents' | 'refunded_cents'>) {
  return {
    price_cents: row.price_cents,
    price_paid_cents: row.price_cents - (row.discount_cents ?? 0),
    fee_cents: row.fee_cents ?? 0,
    tax_cents: row.tax_cents ?? 0,
    refunded_cents: row.refunded_cents ?? null,
  };
}

/**
 * A ticket as its buyer, its holder and the org's owner and staff see it,
 * with the code (D30). For a webhook payload use `serializeTicketWithoutCode`.
 */
export function serializeTicket(row: TicketRow) {
  return {
    id: row.id,
    order_id: row.order_id,
    event_id: row.event_id,
    ticket_type_id: row.ticket_type_id,
    // The seat label as created, or null for a ticket of an unseated type (Addendum B).
    seat: row.seat ?? null,
    holder_email: row.holder_email,
    holder_name: row.holder_name,
    code: row.code,
    status: row.status,
    ...ticketAmounts(row),
    checked_in_at: toIso(row.checked_in_at),
    transfer_count: row.transfer_count,
    created_at: toIsoRequired(row.created_at),
  };
}

/** A ticket for a webhook payload: the same object with no `code` field. */
export function serializeTicketWithoutCode(row: Omit<TicketRow, 'code'>): Omit<SerializedTicket, 'code'> {
  return {
    id: row.id,
    order_id: row.order_id,
    event_id: row.event_id,
    ticket_type_id: row.ticket_type_id,
    // The seat label as created, or null for a ticket of an unseated type (Addendum B).
    seat: row.seat ?? null,
    holder_email: row.holder_email,
    holder_name: row.holder_name,
    status: row.status,
    ...ticketAmounts(row),
    checked_in_at: toIso(row.checked_in_at),
    transfer_count: row.transfer_count,
    created_at: toIsoRequired(row.created_at),
  };
}

/** An attendee list item: a ticket plus `ticket_type_name` (D35). */
export function serializeAttendee(row: TicketRow & { ticket_type_name: string }) {
  return { ...serializeTicket(row), ticket_type_name: row.ticket_type_name };
}

export function serializeRefund(row: RefundRow) {
  return {
    id: row.id,
    order_id: row.order_id,
    amount_cents: row.amount_cents,
    ticket_ids: row.ticket_ids,
    created_at: toIsoRequired(row.created_at),
  };
}

export function serializeLedgerEntry(row: LedgerEntryRow) {
  return {
    id: row.id,
    org_id: row.org_id,
    order_id: row.order_id,
    type: row.type,
    amount_cents: row.amount_cents,
    created_at: toIsoRequired(row.created_at),
  };
}

/** A webhook without its secret. The secret is returned only by the create route. */
export function serializeWebhook(row: Pick<WebhookRow, 'id' | 'org_id' | 'url' | 'events' | 'created_at'>) {
  return {
    id: row.id,
    org_id: row.org_id,
    url: row.url,
    events: row.events,
    created_at: toIsoRequired(row.created_at),
  };
}

export function serializeDeliveryAttempt(row: DeliveryAttemptRow) {
  return {
    id: row.id,
    webhook_id: row.webhook_id,
    event_id: row.event_id,
    event_type: row.event_type,
    attempt: row.attempt,
    status_code: row.status_code,
    created_at: toIsoRequired(row.created_at),
  };
}
