import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import type { Queryable } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { notFound } from '../../http/errors';
import { ok, publicRoute } from '../../http/route';
import { setSeatReleaser } from '../../shared/stock';
import { lockEvent, lockEventTicketTypes, releaseLapsedHolds } from '../orders';
import { freeSeats } from './store';

// The seats module (Addendum B, part 3): the public seat map, and the seat
// operations the order flow and the stock seam call (store.ts, labels.ts).

interface SeatMapRow {
  /** The seat's position, which is what the list is ordered and paged by. */
  seq: number;
  label: string;
  status: 'available' | 'held' | 'sold';
  /** True for a seat held by an order whose hold had run out when the page was read. Never sent. */
  lapsed: boolean;
}

/**
 * One page of a seat map, in one statement: the seats as stored, each with
 * `lapsed`, which marks a seat held by an order whose hold had run out when
 * the statement started. The event must still be published.
 */
function readSeatPage(q: Queryable, ticketTypeId: string, after: number, limit: number): Promise<SeatMapRow[]> {
  return q.rows<SeatMapRow>(
    `SELECT s.position AS seq, s.label, s.status,
            COALESCE(o.expires_at <= statement_timestamp(), false) AS lapsed
       FROM seats s
       JOIN ticket_types t ON t.id = s.ticket_type_id
       JOIN events e ON e.id = t.event_id AND e.status = 'published'
       LEFT JOIN orders o ON o.id = s.order_id AND s.status = 'held' AND o.status = 'pending'
      WHERE s.ticket_type_id = $1 AND s.position > $2
      ORDER BY s.position
      LIMIT $3`,
    [ticketTypeId, after, limit + 1],
  );
}

/**
 * The page for a moment at which a hold on it has lapsed. In one
 * transaction, with the event's ticket types locked: the event's lapsed
 * holds are released (each freed seat goes to the next person waiting, one
 * seat a person, as on any release), and the page is read. Nothing else can
 * change a seat of the event in between, so the statuses are those of one
 * moment: the release. A hold that runs out after that moment is still a
 * hold at that moment and reads `held`.
 */
function settleAndReadSeatPage(eventId: string, ticketTypeId: string, after: number, limit: number): Promise<SeatMapRow[]> {
  return withTransaction(async (tx) => {
    if (!(await lockEvent(tx, eventId))) return [];
    const ticketTypes = await lockEventTicketTypes(tx, eventId);
    await releaseLapsedHolds(tx, ticketTypes.map((row) => row.id), { locked: true });
    return readSeatPage(tx, ticketTypeId, after, limit);
  });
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
      // Only the label and the status leave this handler: the map says
      // nothing about who holds a seat.
      let rows = await readSeatPage(db, ctx.res.ticketTypeId, ctx.page.after, ctx.page.limit);
      if (rows.some((row) => row.lapsed)) {
        // A seat on this page is held by an order whose hold has run out
        // (D29). A page with no such seat costs the one statement above,
        // whatever is lapsing elsewhere.
        rows = await settleAndReadSeatPage(ctx.res.eventId, ctx.res.ticketTypeId, ctx.page.after, ctx.page.limit);
      }
      if (rows.length === 0) {
        // Nothing to show: an unseated type, the end of the list, or an event that was just cancelled.
        const still = await db.maybeOne(`SELECT 1 FROM events WHERE id = $1 AND status = 'published'`, [ctx.res.eventId]);
        if (!still) throw notFound();
      }
      return ok(ctx.paginate(rows, (row) => ({ label: row.label, status: row.status })));
    },
  });
}
