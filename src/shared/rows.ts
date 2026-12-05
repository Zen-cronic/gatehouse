// Row types: one interface per table, with the column names of migrations/0001.
// `seq` is the hidden creation-order column that lists and cursors use.

export type Role = 'owner' | 'staff';
export type TeamRole = 'lead' | 'member';
export type WebhookScope = 'org' | 'lead';
export type EventStatus = 'draft' | 'published' | 'cancelled';
export type OrderStatus = 'pending' | 'paid' | 'cancelled' | 'expired' | 'partially_refunded' | 'refunded';
export type TicketStatus = 'valid' | 'void' | 'checked_in';
export type LedgerEntryType = 'payment' | 'refund';

export const WEBHOOK_EVENT_TYPES = [
  'order.paid',
  'order.refunded',
  'ticket.checked_in',
  'waitlist.promoted',
  'event.cancelled',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export interface UserRow {
  id: string;
  seq: number;
  email: string;
  name: string;
  password_hash: string;
  created_at: Date;
}

export interface OrgRow {
  id: string;
  seq: number;
  name: string;
  slug: string;
  created_at: Date;
}

export interface MembershipRow {
  org_id: string;
  user_id: string;
  role: Role;
  seq: number;
  created_at: Date;
}

export interface EventRow {
  id: string;
  seq: number;
  org_id: string;
  title: string;
  description: string;
  timezone: string;
  /** Wall-clock time exactly as sent: YYYY-MM-DDTHH:mm or YYYY-MM-DDTHH:mm:ss (D18). */
  starts_at_local: string;
  ends_at_local: string;
  starts_at: Date;
  ends_at: Date;
  status: EventStatus;
  has_cover: boolean;
  /** The team the event belongs to, or null for none (Addendum A). */
  team_id: string | null;
  published_at: Date | null;
  cancelled_at: Date | null;
  created_at: Date;
}

export interface TicketTypeRow {
  id: string;
  seq: number;
  event_id: string;
  name: string;
  price_cents: number;
  quantity: number;
  max_per_order: number;
  sales_start: Date | null;
  sales_end: Date | null;
  held: number;
  sold: number;
  created_at: Date;
}

export interface OrderItemRow {
  ticket_type_id: string;
  quantity: number;
  unit_price_cents: number;
}

export interface OrderRow {
  id: string;
  seq: number;
  user_id: string;
  event_id: string;
  org_id: string;
  status: OrderStatus;
  total_cents: number;
  expires_at: Date | null;
  card_last4: string | null;
  source: 'checkout' | 'waitlist';
  paid_at: Date | null;
  created_at: Date;
}

/** An order row read with `ORDER_SELECT`, which adds the `items` array. */
export interface OrderWithItemsRow extends OrderRow {
  items: OrderItemRow[] | null;
}

export interface TicketRow {
  id: string;
  seq: number;
  order_id: string | null;
  event_id: string;
  ticket_type_id: string;
  holder_email: string;
  holder_name: string;
  code: string;
  status: TicketStatus;
  price_cents: number;
  checked_in_at: Date | null;
  voided_at: Date | null;
  refund_id: string | null;
  created_at: Date;
}

export interface RefundRow {
  id: string;
  seq: number;
  org_id: string;
  order_id: string;
  amount_cents: number;
  ticket_ids: string[];
  reason: 'refund' | 'event_cancelled';
  created_at: Date;
}

export interface LedgerEntryRow {
  id: string;
  seq: number;
  org_id: string;
  order_id: string;
  refund_id: string | null;
  type: LedgerEntryType;
  amount_cents: number;
  created_at: Date;
}

export interface WaitlistEntryRow {
  id: string;
  seq: number;
  ticket_type_id: string;
  event_id: string;
  user_id: string;
  created_at: Date;
}

export interface WebhookRow {
  id: string;
  seq: number;
  org_id: string;
  url: string;
  events: WebhookEventType[];
  secret: string;
  /** Who created it. Null only for webhooks made before teams existed. */
  created_by: string | null;
  /** 'org': receives everything. 'lead': only events its creator leads when they fire. */
  scope: WebhookScope;
  created_at: Date;
}

export interface WebhookEventRow {
  id: string;
  seq: number;
  org_id: string;
  type: WebhookEventType;
  payload: Record<string, unknown>;
  created_at: Date;
}

export interface WebhookDeliveryRow {
  id: string;
  seq: number;
  event_id: string;
  webhook_id: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  next_attempt_at: Date;
  locked_until: Date | null;
  completed_at: Date | null;
  created_at: Date;
}

export interface DeliveryAttemptRow {
  id: string;
  seq: number;
  delivery_id: string;
  webhook_id: string;
  event_id: string;
  event_type: WebhookEventType;
  attempt: number;
  status_code: number | null;
  error: string | null;
  created_at: Date;
}

export interface TeamRow {
  id: string;
  seq: number;
  org_id: string;
  name: string;
  parent_team_id: string | null;
  created_at: Date;
}

export interface TeamMembershipRow {
  team_id: string;
  user_id: string;
  org_id: string;
  role: TeamRole;
  seq: number;
  created_at: Date;
}
