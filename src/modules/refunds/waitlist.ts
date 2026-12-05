import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, notFound } from '../../http/errors';
import { lockEvent, lockEventTicketTypes, lockTicketTypes, releaseLapsedHolds } from '../orders';

// The waitlist routes: join, leave and read your position. Promotion itself
// lives in the orders module (the promoter the stock seam calls whenever
// stock is released); nothing here creates an order.
//
// A position is the number of entries for the ticket type with a `seq` at or
// below the caller's own. Entries are deleted on leave and on promotion, so
// everyone behind moves up with no renumbering. Joins for one ticket type
// run one after the other (each holds the ticket type's row lock), so `seq`
// order is arrival order and two joins never get the same position.

/**
 * Stage 2 for the three routes: the event must be published and the ticket
 * type must be one of its own. A draft, a cancelled event, an unknown id and
 * a ticket type of another event are the same 404.
 */
export async function loadWaitlistTarget(eventId: string, ticketTypeId: string): Promise<{ eventId: string; ticketTypeId: string }> {
  const found = await db.maybeOne(
    `SELECT 1
       FROM ticket_types t
       JOIN events e ON e.id = t.event_id
      WHERE t.id = $1 AND e.id = $2 AND e.status = 'published'`,
    [ticketTypeId, eventId],
  );
  if (!found) throw notFound();
  return { eventId, ticketTypeId };
}

/** Thrown inside the transaction to start again with every ticket type of the event locked. */
class NeedsEveryLock extends Error {
  constructor() {
    super('Every ticket type of the event must be locked');
  }
}

/**
 * Joins the waitlist of a ticket type. In order (D34):
 *
 *   1. the event is locked (shared) and must still be published, and the
 *      ticket type must be its own: 404
 *   2. the event has started: 409 `sales_closed`
 *   3. holds that have lapsed on this ticket type are released first, so
 *      `remaining` is right at this instant (D29); units remain: 409 `not_sold_out`
 *   4. the caller is already on the list: 409 `already_on_waitlist`
 *
 * Returns the caller's position, counted in the same transaction.
 */
export async function joinWaitlist(userId: string, eventId: string, ticketTypeId: string): Promise<number> {
  // The first try locks this ticket type only. If a lapsed order holds it
  // together with a ticket type that is not locked, the transaction starts
  // again with every ticket type of the event locked; an order holds ticket
  // types of one event only, so then no lapsed hold is out of reach.
  let lockAll = false;
  for (;;) {
    try {
      return await withTransaction(async (tx): Promise<number> => {
        const event = await lockEvent(tx, eventId);
        if (!event || event.status !== 'published') throw notFound();
        const locked = lockAll ? await lockEventTicketTypes(tx, eventId) : await lockTicketTypes(tx, [ticketTypeId], eventId);
        if (!locked.some((row) => row.id === ticketTypeId)) throw notFound();
        if (event.now.getTime() >= event.starts_at.getTime()) {
          throw conflict('sales_closed', 'The event has started');
        }

        // A lapsed order that also holds a ticket type not locked here is
        // left alone and reported; start again with every type locked.
        const lapsed = await releaseLapsedHolds(tx, locked.map((row) => row.id), { locked: true });
        if (lapsed.unlockedTicketTypeIds.length > 0) throw new NeedsEveryLock();

        // Read after the release: the row is locked, so this is the stock now.
        const stock = await tx.one<{ remaining: number }>(
          'SELECT quantity - held - sold AS remaining FROM ticket_types WHERE id = $1',
          [ticketTypeId],
        );
        if (stock.remaining > 0) throw conflict('not_sold_out', 'Tickets of this type are still on sale');

        const entry = await tx.maybeOne<{ seq: number }>(
          `INSERT INTO waitlist_entries (ticket_type_id, event_id, user_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (ticket_type_id, user_id) DO NOTHING
           RETURNING seq`,
          [ticketTypeId, eventId, userId],
        );
        if (!entry) throw conflict('already_on_waitlist', 'You are already on this waitlist');
        const place = await tx.one<{ position: number }>(
          'SELECT COUNT(*)::int AS position FROM waitlist_entries WHERE ticket_type_id = $1 AND seq <= $2',
          [ticketTypeId, entry.seq],
        );
        return place.position;
      });
    } catch (err) {
      if (!(err instanceof NeedsEveryLock) || lockAll) throw err;
      lockAll = true;
    }
  }
}

/** Leaves the waitlist. Returns false when the caller was not on it. */
export async function leaveWaitlist(userId: string, ticketTypeId: string): Promise<boolean> {
  const removed = await db.query('DELETE FROM waitlist_entries WHERE ticket_type_id = $1 AND user_id = $2', [
    ticketTypeId,
    userId,
  ]);
  return removed.rowCount === 1;
}

/** The caller's position, starting at 1, or null when they are not on the list. */
export async function waitlistPosition(userId: string, ticketTypeId: string): Promise<number | null> {
  const row = await db.one<{ position: number }>(
    `SELECT COUNT(*)::int AS position
       FROM waitlist_entries w
      WHERE w.ticket_type_id = $1
        AND w.seq <= (SELECT mine.seq
                        FROM waitlist_entries mine
                       WHERE mine.ticket_type_id = $1 AND mine.user_id = $2)`,
    [ticketTypeId, userId],
  );
  return row.position > 0 ? row.position : null;
}
