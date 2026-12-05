import type { FastifyInstance } from 'fastify';
import { Readable } from 'node:stream';
import type { PoolClient } from 'pg';
import { db, getPool } from '../../db/pool';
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

interface ExportRow {
  seq: number;
  id: string;
  holder_email: string;
  holder_name: string;
  ticket_type_name: string;
  status: string;
  checked_in_at: Date | null;
}

// Codes are never selected (D30).
const EXPORT_PAGE_SQL = `
  SELECT t.seq, t.id, t.holder_email, t.holder_name, tt.name AS ticket_type_name,
         t.status, t.checked_in_at
    FROM tickets t
    JOIN ticket_types tt ON tt.id = t.ticket_type_id
   WHERE t.event_id = $1 AND t.seq > $2
   ORDER BY t.seq
   LIMIT $3`;

function exportPage(rows: ExportRow[]): string {
  let text = '';
  for (const r of rows) {
    text += csvLine([r.id, r.holder_email, r.holder_name, r.ticket_type_name, r.status, toIso(r.checked_in_at)]);
  }
  return text;
}

/**
 * Starts the export's snapshot and reads its first page. The stream yields
 * the header and the first page, then reads and yields the rest; it ends the
 * transaction and returns the connection when it finishes, fails or is
 * abandoned because the client went away.
 */
async function openExportSnapshot(eventId: string): Promise<Readable> {
  const client: PoolClient = await getPool().connect();
  let first: ExportRow[];
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    first = (await client.query<ExportRow>(EXPORT_PAGE_SQL, [eventId, 0, EXPORT_PAGE])).rows;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release(true);
    throw err;
  }
  let started = false;
  async function* pages(): AsyncGenerator<string> {
    started = true;
    let broken = false;
    try {
      yield csvLine(EXPORT_COLUMNS);
      let rows = first;
      for (;;) {
        if (rows.length > 0) yield exportPage(rows);
        const last = rows[rows.length - 1];
        if (rows.length < EXPORT_PAGE || !last) break;
        rows = (await client.query<ExportRow>(EXPORT_PAGE_SQL, [eventId, last.seq, EXPORT_PAGE])).rows;
      }
    } catch (err) {
      broken = true;
      throw err;
    } finally {
      await client.query('COMMIT').catch(() => {
        broken = true;
      });
      client.release(broken);
    }
  }
  const stream = Readable.from(pages());
  // A client that leaves before the first chunk is read: the generator never
  // ran, so its cleanup did not either.
  stream.once('close', () => {
    if (started) return;
    started = true;
    client.query('ROLLBACK').then(
      () => client.release(),
      () => client.release(true),
    );
  });
  return stream;
}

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
      // The export is streamed: one read-only repeatable-read snapshot on its
      // own connection, read 1,000 rows at a time and written as each page is
      // ready, so no size of event has to fit in memory or in one string.
      // The first page is read before the answer starts, so a database
      // failure is still a clean error response.
      const stream = await openExportSnapshot(ctx.res.event.id);
      return raw(200, 'text/csv; charset=utf-8', stream, {
        'Content-Disposition': 'attachment; filename="attendees.csv"',
      });
    },
  });
}
