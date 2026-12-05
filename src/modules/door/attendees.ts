import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { notFound, validationError } from '../../http/errors';
import { withTransaction } from '../../db/tx';
import { ANY_MEMBER, ok, orgRoute, raw } from '../../http/route';
import { v } from '../../http/validate';
import type { TicketRow } from '../../shared/rows';
import { serializeAttendee } from '../../shared/serializers';
import { toIso } from '../../shared/time';
import { csvLine } from './csv';
import { ExportStream, takeExportSlot } from './export-stream';
import { assertCanSee, loadOrgEvent, lockDoorAccess } from './load';

// The attendee list (D35) and the CSV export (D37). Both read the event's
// tickets in creation order through the tickets (event_id, seq) index, with
// the ticket type name joined in, so one query serves one page.

type AttendeeRow = TicketRow & { ticket_type_name: string };

/** Escapes LIKE wildcards so `%`, `_` and `\` in `q` match themselves. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const EXPORT_COLUMNS = ['ticket_id', 'email', 'name', 'ticket_type', 'seat', 'status', 'checked_in_at'];
const EXPORT_PAGE = 1000;

interface ExportRow {
  seq: number;
  id: string;
  holder_email: string;
  holder_name: string;
  ticket_type_name: string;
  /** The seat label, or null for a ticket of an unseated type: an empty cell. */
  seat: string | null;
  status: string;
  checked_in_at: Date | null;
}

// Codes are never selected (D30).
const EXPORT_PAGE_SQL = `
  SELECT t.seq, t.id, t.holder_email, t.holder_name, tt.name AS ticket_type_name,
         t.seat, t.status, t.checked_in_at
    FROM tickets t
    JOIN ticket_types tt ON tt.id = t.ticket_type_id
   WHERE t.event_id = $1 AND t.seq > $2
   ORDER BY t.seq
   LIMIT $3`;

function exportPage(rows: ExportRow[]): string {
  let text = '';
  for (const r of rows) {
    text += csvLine([r.id, r.holder_email, r.holder_name, r.ticket_type_name, r.seat ?? '', r.status, toIso(r.checked_in_at)]);
  }
  return text;
}

/**
 * The whole export, read 1,000 rows at a time inside one repeatable-read
 * transaction and kept as one Buffer per page. The transaction and its
 * connection end before anything is sent, so a client that reads slowly or
 * stops reading holds only its own response in memory, never a database
 * connection; no single string has to hold the whole file.
 */
async function readExport(
  caller: { orgId: string; userId: string },
  eventId: string,
  signal: AbortSignal,
): Promise<Buffer[]> {
  return withTransaction(
    async (tx) => {
      // The caller's access (membership, role and teams, through the shared
      // seam) and the event's team are read first, in the same snapshot as the
      // rows: a member removed, or moved out of sight of the event, before
      // the snapshot gets 404 and sees nothing added afterwards.
      const access = await lockDoorAccess(tx, caller.orgId, caller.userId, ANY_MEMBER);
      const event = await tx.maybeOne<{ team_id: string | null }>(
        'SELECT team_id FROM events WHERE id = $1 AND org_id = $2',
        [eventId, caller.orgId],
      );
      if (!event) throw notFound();
      assertCanSee(access, event.team_id);
      const pages: Buffer[] = [Buffer.from(csvLine(EXPORT_COLUMNS), 'utf8')];
      let after = 0;
      for (;;) {
        // A client that has gone away gets no more pages read for it.
        if (signal.aborted) throw validationError('The client closed the request');
        const rows = await tx.rows<ExportRow>(EXPORT_PAGE_SQL, [eventId, after, EXPORT_PAGE]);
        if (rows.length > 0) pages.push(Buffer.from(exportPage(rows), 'utf8'));
        const last = rows[rows.length - 1];
        if (rows.length < EXPORT_PAGE || !last) return pages;
        after = last.seq;
      }
    },
    { isolation: 'repeatable read' },
  );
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
      // At most EXPORT_SLOTS exports at once, EXPORT_SLOTS_PER_ORG per org (429 beyond); each is read in
      // full from one snapshot first, then sent in slices and dropped if its
      // client stops reading (G19).
      const release = takeExportSlot(ctx.org.id);
      let pages: Buffer[];
      try {
        pages = await readExport({ orgId: ctx.org.id, userId: ctx.user.id }, ctx.res.event.id, ctx.signal);
      } catch (err) {
        release();
        throw err;
      }
      const stream = new ExportStream(pages, release);
      return raw(200, 'text/csv; charset=utf-8', stream, {
        'Content-Disposition': 'attachment; filename="attendees.csv"',
      });
    },
  });
}
