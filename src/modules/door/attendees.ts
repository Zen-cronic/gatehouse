import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { ANY_MEMBER, ok, orgRoute, raw } from '../../http/route';
import { v } from '../../http/validate';
import type { TicketRow } from '../../shared/rows';
import { serializeAttendee } from '../../shared/serializers';
import { toIso } from '../../shared/time';
import { csvLine } from './csv';
import { loadOrgEvent } from './load';

// The attendee list (D35) and the CSV export (D37). Both read the event's
// tickets in creation order through the tickets (event_id, seq) index, with
// the ticket type name joined in, so one query serves one page.

type AttendeeRow = TicketRow & { ticket_type_name: string };

/** Escapes LIKE wildcards so `%`, `_` and `\` in `q` match themselves. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const EXPORT_COLUMNS = ['ticket_id', 'email', 'name', 'ticket_type', 'status', 'checked_in_at'];
const EXPORT_PAGE = 1000;

export function registerAttendeeRoutes(app: FastifyInstance): void {
  // GET /api/orgs/{orgId}/events/{eventId}/attendees
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/events/:eventId/attendees',
    roles: ANY_MEMBER,
    load: loadOrgEvent,
    // `q` is a filter, so it is part of the cursor binding (D7). It is
    // lower-cased first: the match ignores case, so equal searches bind equally.
    query: v.query({
      q: v.optional(v.custom((value, reject) => {
        if (typeof value !== 'string') reject('must be given once');
        const q = v.string({ max: 254 }).parse(value, 'query.q').toLowerCase();
        // An empty search is no filter, and binds the cursor like no `q` at all.
        return q === '' ? undefined : q;
      })),
    }),
    paginated: true,
    handler: async (ctx) => {
      const q = ctx.query.q;
      const params: unknown[] = [ctx.res.event.id, ctx.page.after, ctx.page.limit + 1];
      let filter = '';
      if (q !== undefined) {
        params.push(likePattern(q));
        filter = `AND (t.holder_name ILIKE $4 ESCAPE '\\' OR t.holder_email ILIKE $4 ESCAPE '\\')`;
      }
      const rows = await db.rows<AttendeeRow>(
        `SELECT t.*, tt.name AS ticket_type_name
           FROM tickets t
           JOIN ticket_types tt ON tt.id = t.ticket_type_id
          WHERE t.event_id = $1 AND t.seq > $2 ${filter}
          ORDER BY t.seq
          LIMIT $3`,
        params,
      );
      return ok(ctx.paginate(rows, serializeAttendee));
    },
  });

  // GET /api/orgs/{orgId}/events/{eventId}/attendees.csv
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/events/:eventId/attendees.csv',
    roles: ANY_MEMBER,
    load: loadOrgEvent,
    handler: async (ctx) => {
      // Pages of rows from one snapshot, turned into text page by page, so the
      // export is consistent and never holds every ticket as objects. Codes
      // are never selected (D30).
      const chunks = await withTransaction(
        async (tx) => {
          const out: string[] = [csvLine(EXPORT_COLUMNS)];
          let after = 0;
          for (;;) {
            const rows = await tx.rows<{
              seq: number;
              id: string;
              holder_email: string;
              holder_name: string;
              ticket_type_name: string;
              status: string;
              checked_in_at: Date | null;
            }>(
              `SELECT t.seq, t.id, t.holder_email, t.holder_name, tt.name AS ticket_type_name,
                      t.status, t.checked_in_at
                 FROM tickets t
                 JOIN ticket_types tt ON tt.id = t.ticket_type_id
                WHERE t.event_id = $1 AND t.seq > $2
                ORDER BY t.seq
                LIMIT $3`,
              [ctx.res.event.id, after, EXPORT_PAGE],
            );
            let page = '';
            for (const r of rows) {
              page += csvLine([r.id, r.holder_email, r.holder_name, r.ticket_type_name, r.status, toIso(r.checked_in_at)]);
            }
            out.push(page);
            const last = rows[rows.length - 1];
            if (rows.length < EXPORT_PAGE || !last) return out;
            after = last.seq;
          }
        },
        { isolation: 'repeatable read' },
      );
      return raw(200, 'text/csv; charset=utf-8', chunks.join(''), {
        'Content-Disposition': 'attachment; filename="attendees.csv"',
      });
    },
  });
}
