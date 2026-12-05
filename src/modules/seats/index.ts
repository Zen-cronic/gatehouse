import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { notFound } from '../../http/errors';
import { ok, publicRoute } from '../../http/route';
import { setSeatReleaser } from '../../shared/stock';
import { settleLapsedHoldsOfEvent } from '../orders';
import { freeSeats } from './store';

// The seats module (Addendum B, part 3): the public seat map, and the seat
// operations the order flow and the stock seam call (store.ts, labels.ts).

interface SeatMapRow {
  /** The seat's position, which is what the list is ordered and paged by. */
  seq: number;
  label: string;
  status: 'available' | 'held' | 'sold';
}

/** The seats module: the seat map route and the seat release behind the stock seam. */
export function register(app: FastifyInstance): void {
  setSeatReleaser(freeSeats);

  // GET /api/events/{eventId}/ticket-types/{ttId}/seats
  publicRoute(app, {
    method: 'GET',
    path: '/api/events/:eventId/ticket-types/:ttId/seats',
    load: async (ctx) => {
      // A draft, a cancelled event, an unknown id and a ticket type of
      // another event are the same 404, as on the other public routes.
      const found = await db.maybeOne<{ id: string; event_id: string }>(
        `SELECT t.id, t.event_id
           FROM ticket_types t
           JOIN events e ON e.id = t.event_id
          WHERE t.id = $1 AND e.id = $2 AND e.status = 'published'`,
        [ctx.params.ttId, ctx.params.eventId],
      );
      if (!found) throw notFound();
      return { ticketTypeId: found.id, eventId: found.event_id };
    },
    paginated: true,
    handler: async (ctx) => {
      // Holds that have lapsed are released first (to the waitlist first),
      // as for `remaining` (D29). Nearly always one indexed read.
      await settleLapsedHoldsOfEvent(ctx.res.eventId);
      // One statement: the event must still be published, and a hold that
      // lapsed since the line above shows as available unless someone is
      // waiting for the seat. Only the label and the status are read: the
      // map says nothing about who holds a seat.
      const rows = await db.rows<SeatMapRow & { published: boolean }>(
        `SELECT s.position AS seq, s.label,
                CASE WHEN s.status = 'held'
                          AND o.expires_at <= statement_timestamp()
                          AND NOT EXISTS (SELECT 1 FROM waitlist_entries w WHERE w.ticket_type_id = s.ticket_type_id)
                     THEN 'available'
                     ELSE s.status END AS status
           FROM seats s
           JOIN ticket_types t ON t.id = s.ticket_type_id
           JOIN events e ON e.id = t.event_id AND e.status = 'published'
           LEFT JOIN orders o ON o.id = s.order_id AND s.status = 'held' AND o.status = 'pending'
          WHERE s.ticket_type_id = $1 AND s.position > $2
          ORDER BY s.position
          LIMIT $3`,
        [ctx.res.ticketTypeId, ctx.page.after, ctx.page.limit + 1],
      );
      if (rows.length === 0) {
        // Nothing to show: an unseated type, the end of the list, or an event that was just cancelled.
        const still = await db.maybeOne(`SELECT 1 FROM events WHERE id = $1 AND status = 'published'`, [ctx.res.eventId]);
        if (!still) throw notFound();
      }
      return ok(ctx.paginate(rows, (row) => ({ label: row.label, status: row.status })));
    },
  });
}
