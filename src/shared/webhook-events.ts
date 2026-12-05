import type { Tx } from '../db/pool';
import { newId } from './ids';
import type { WebhookEventType } from './rows';

// The webhook outbox seam (E5). A module that performs a triggering action
// calls `enqueueWebhookEvent` inside that action's transaction. The event and
// one delivery row per subscribed webhook commit or roll back with the
// action, so each action yields exactly one logical delivery per webhook and
// nothing is lost on a restart. The delivery worker in the webhooks module
// sends them later; no HTTP happens here.

/** Postgres notification channel that wakes the delivery worker after a commit. */
export const WEBHOOK_NOTIFY_CHANNEL = 'gatehouse_webhook_deliveries';

export interface WebhookEventInput {
  /** The org that owns the resource. Only this org's webhooks receive the event. */
  orgId: string;
  type: WebhookEventType;
  /**
   * The `data` object of the delivery body, built with the shared
   * serializers: `{order}` for order.paid and waitlist.promoted,
   * `{order, refund}` for order.refunded, `{ticket}` for ticket.checked_in,
   * `{event}` for event.cancelled (D41).
   */
  data: Record<string, unknown>;
}

export interface EnqueuedWebhookEvent {
  /** The event id: the `id` of the delivery body, the same on every retry. */
  eventId: string;
  /** How many webhooks are subscribed, which is how many deliveries were queued. */
  deliveries: number;
}

/** Removes every `code` key, at any depth, so a ticket code can never reach a webhook. */
function withoutTicketCodes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTicketCodes);
  if (value !== null && typeof value === 'object') {
    const copy: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'code') continue;
      copy[key] = withoutTicketCodes(inner);
    }
    return copy;
  }
  return value;
}

export async function enqueueWebhookEvent(tx: Tx, event: WebhookEventInput): Promise<EnqueuedWebhookEvent> {
  const eventId = newId();
  const payload = JSON.stringify(withoutTicketCodes(event.data));
  const result = await tx.query(
    `WITH new_event AS (
       INSERT INTO webhook_events (id, org_id, type, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       RETURNING id
     )
     INSERT INTO webhook_deliveries (event_id, webhook_id)
     SELECT new_event.id, w.id
       FROM new_event, webhooks w
      WHERE w.org_id = $2 AND $3 = ANY (w.events)`,
    [eventId, event.orgId, event.type, payload],
  );
  const deliveries = result.rowCount ?? 0;
  if (deliveries > 0) {
    // Delivered to listeners only when this transaction commits.
    await tx.query('SELECT pg_notify($1, $2)', [WEBHOOK_NOTIFY_CHANNEL, eventId]);
  }
  return { eventId, deliveries };
}
