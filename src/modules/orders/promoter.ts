import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import type { EventStatus, TicketTypeRow } from '../../shared/rows';
import { serializeOrder } from '../../shared/serializers';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { lockEvent, lockTicketTypes } from './locks';
import { nextFreeSeat } from '../seats/store';
import { placeOrder } from './place';

interface WaitingUser {
  entry_id: string;
  user_id: string;
  email: string;
  name: string;
}

interface PromotionEvent {
  id: string;
  org_id: string;
  status: EventStatus;
  starts_at: Date;
  tax_rate_bps: number;
  now: Date;
}

/**
 * The waitlist promoter, registered with `setWaitlistPromoter`. The stock
 * seam calls it inside the transaction that has just released stock for a
 * ticket type (an order cancelled or expired, a refund, a quantity raise),
 * so the caller already holds that ticket type's row lock.
 *
 * While units remain and people are waiting, the first in line gets an
 * order for one ticket at the ticket type's current price and fee and the
 * event's current tax rate, never with a promo code (B3): `pending` with a
 * normal hold, or `paid` with its ticket when the total is 0. They leave the waitlist and
 * `waitlist.promoted` is queued, all in the caller's transaction. Nothing
 * happens when the waitlist is empty, the event is not published or the
 * event has started (D34); the ticket type's own sales window does not
 * matter. Released stock is therefore on public sale only once nobody is
 * waiting. Checkout calls it too, before it reserves, and `serveWaitlists`
 * below catches up on units that could not be handed over at release.
 */
export async function promoteWaitlist(tx: Tx, ticketTypeId: string): Promise<void> {
  // The common case, answered from the index: nobody is waiting.
  const waiting = await tx.maybeOne('SELECT 1 FROM waitlist_entries WHERE ticket_type_id = $1 LIMIT 1', [ticketTypeId]);
  if (!waiting) return;

  const ticketType = await tx.maybeOne<TicketTypeRow>('SELECT * FROM ticket_types WHERE id = $1 FOR UPDATE', [
    ticketTypeId,
  ]);
  if (!ticketType) return;
  const event = await tx.maybeOne<PromotionEvent>(
    'SELECT id, org_id, status, starts_at, tax_rate_bps, statement_timestamp() AS now FROM events WHERE id = $1',
    [ticketType.event_id],
  );
  // D34: a free unit goes to the first in line at any time before the event
  // starts, whether or not the ticket type's own sales window is open.
  if (!event || event.status !== 'published' || event.now.getTime() >= event.starts_at.getTime()) return;

  let free = ticketType.quantity - ticketType.held - ticketType.sold;
  while (free > 0) {
    // Oldest first. A row someone is deleting right now (leaving the list)
    // is waited for and then skipped, so the loop asks again until the
    // units or the list run out.
    const next = await tx.rows<WaitingUser>(
      `SELECT w.id AS entry_id, w.user_id, u.email, u.name
         FROM waitlist_entries w
         JOIN users u ON u.id = w.user_id
        WHERE w.ticket_type_id = $1
        ORDER BY w.seq
        LIMIT $2
          FOR UPDATE OF w`,
      [ticketTypeId, free],
    );
    if (next.length === 0) return;
    for (const person of next) {
      // For a seated ticket type the order is for a seat that was just
      // freed: the free seat that comes first in the seat list.
      const seat = ticketType.seated ? await nextFreeSeat(tx, ticketType.id) : null;
      if (ticketType.seated && !seat) return;
      const { order } = await placeOrder(tx, {
        buyer: { id: person.user_id, email: person.email, name: person.name },
        event,
        lines: [{ ticketType, quantity: 1, ...(seat ? { seats: [seat] } : {}) }],
        source: 'waitlist',
      });
      await tx.query('DELETE FROM waitlist_entries WHERE id = $1', [person.entry_id]);
      await enqueueWebhookEvent(tx, {
        orgId: event.org_id,
        eventId: event.id,
        type: 'waitlist.promoted',
        data: { order: serializeOrder(order) },
      });
      free -= 1;
    }
  }
}

const CATCH_UP_BATCH = 200;

/**
 * One pass of the waitlist catch-up loop. Promotion happens in the
 * transaction that releases a unit. Two rare cases leave a free unit beside
 * people waiting: a release after the event's start followed by an edit
 * that moves the start into the future, and a promotion rolled back with
 * the checkout that made it. This pass finds ticket types of published
 * events that have not started, have a free unit and have people waiting,
 * and serves them. Each ticket type is its own short transaction with the
 * usual lock order.
 */
export async function serveWaitlists(): Promise<void> {
  const due = await db.rows<{ id: string; event_id: string }>(
    `SELECT t.id, t.event_id
       FROM ticket_types t
       JOIN events e ON e.id = t.event_id
      WHERE t.id IN (SELECT ticket_type_id FROM waitlist_entries)
        AND t.quantity - t.held - t.sold > 0
        AND e.status = 'published'
        AND e.starts_at > statement_timestamp()
      ORDER BY t.id
      LIMIT $1`,
    [CATCH_UP_BATCH],
  );
  for (const row of due) {
    await withTransaction(async (tx) => {
      if (!(await lockEvent(tx, row.event_id))) return;
      await lockTicketTypes(tx, [row.id]);
      await promoteWaitlist(tx, row.id);
    });
  }
}
