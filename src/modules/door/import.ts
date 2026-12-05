import type { FastifyInstance } from 'fastify';
import { withTransaction } from '../../db/tx';
import { AppError, conflict, notFound, payloadTooLarge, validationError } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute } from '../../http/route';
import { isStorableText, v } from '../../http/validate';
import { newTicketCode } from '../../shared/ids';
import { reserveStock } from '../../shared/stock';
// Exported by the orders module: the event's queue, and the D29 release of lapsed holds.
import { queueOnEvent, releaseLapsedHolds } from '../orders';
import { parseCsv } from './csv';
import { assertCanSee, loadOrgEvent, lockDoorAccess } from './load';

// CSV import of complimentary tickets (D36). Order of checks: the upload
// (400, 413 for the byte size), the text and the header (400), the row count
// (413), then each row (reported, not fatal), then in one transaction the
// event's state (409 event_cancelled) and the stock (409 sold_out). Either
// every valid row becomes a ticket or nothing is written.

export const MAX_IMPORT_BYTES = 1_048_576;
export const MAX_IMPORT_ROWS = 1000;
const COLUMNS = ['email', 'name', 'ticket_type'] as const;
const NAME_MAX = 200;

interface RowError {
  row: number;
  reason: string;
}

interface ValidRow {
  email: string;
  name: string;
  ticketTypeId: string;
}

const emailSchema = v.email();

function codePoints(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

/** The file as text: UTF-8, with a leading byte order mark dropped. */
function decode(data: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(data);
  } catch {
    throw validationError('The file must be UTF-8 text');
  }
  if (text.includes('\u0000')) throw validationError('The file must be text');
  return text;
}

/** Column positions from the header row: exactly email, name, ticket_type, in any order. */
function readHeader(cells: string[]): Record<(typeof COLUMNS)[number], number> {
  const names = cells.map((c) => c.trim().toLowerCase());
  const valid =
    names.length === COLUMNS.length &&
    new Set(names).size === COLUMNS.length &&
    COLUMNS.every((column) => names.includes(column));
  if (!valid) throw validationError('The header row must have the columns email, name and ticket_type');
  return {
    email: names.indexOf('email'),
    name: names.indexOf('name'),
    ticket_type: names.indexOf('ticket_type'),
  };
}

export function registerImportRoutes(app: FastifyInstance): void {
  // POST /api/orgs/{orgId}/events/{eventId}/attendees/import
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/events/:eventId/attendees/import',
    roles: ANY_MEMBER,
    load: loadOrgEvent,
    upload: { field: 'file', maxFileBytes: MAX_IMPORT_BYTES },
    handler: async (ctx) => {
      const eventId = ctx.res.event.id;
      // Header plus one row more than allowed: enough to know the file is too long.
      const parsed = parseCsv(decode(ctx.file.data), { maxRecords: MAX_IMPORT_ROWS + 2 });
      // Blank lines are skipped by the reader and not counted (D36).
      const [header, ...dataRows] = parsed.records;
      if (!header) throw validationError('The file must start with a header row');
      if (header.malformed) throw validationError('The header row is not valid CSV');
      const at = readHeader(header.cells);
      if (parsed.truncated || dataRows.length > MAX_IMPORT_ROWS) {
        throw payloadTooLarge(`The file has more than ${MAX_IMPORT_ROWS} data rows`);
      }

      // Rows checked on their own; ticket type names are resolved in the transaction.
      const shapeErrors: RowError[] = [];
      const candidates: Array<{ row: number; email: string; name: string; typeName: string }> = [];
      dataRows.forEach((line, index) => {
        const row = index + 1;
        if (line.malformed) {
          shapeErrors.push({ row, reason: 'The row is not valid CSV: a quote is not closed, or text follows a closing quote' });
          return;
        }
        if (line.cells.length !== COLUMNS.length) {
          shapeErrors.push({ row, reason: `The row must have ${COLUMNS.length} columns` });
          return;
        }
        const rawEmail = line.cells[at.email] as string;
        const name = line.cells[at.name] as string;
        const typeName = line.cells[at.ticket_type] as string;
        let email: string;
        try {
          email = emailSchema.parse(rawEmail, 'email');
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          shapeErrors.push({ row, reason: 'email must be an email address' });
          return;
        }
        if (name.trim() === '') {
          shapeErrors.push({ row, reason: 'name must not be empty' });
          return;
        }
        if (codePoints(name) > NAME_MAX || !isStorableText(name)) {
          shapeErrors.push({ row, reason: `name must be at most ${NAME_MAX} characters` });
          return;
        }
        candidates.push({ row, email, name, typeName });
      });

      // May run more than once (a deadlock retry), so it builds its result afresh.
      const { valid, errors } = await withTransaction(async (tx) => {
        // The caller's access as it is now (membership, role and teams).
        const access = await lockDoorAccess(tx, ctx.org.id, ctx.user.id, ANY_MEMBER);
        // Its turn in the event's queue first, like every transaction under an event; then it
        // shares the event row with other imports and waits for a cancellation or a team change.
        await queueOnEvent(tx, eventId, 'shared');
        const event = await tx.maybeOne<{ status: string; team_id: string | null }>(
          'SELECT status, team_id FROM events WHERE id = $1 AND org_id = $2 FOR SHARE',
          [eventId, ctx.org.id],
        );
        if (!event) throw notFound();
        assertCanSee(access, event.team_id);
        if (event.status === 'cancelled') throw conflict('event_cancelled', 'The event is cancelled');

        // The event's ticket types, locked in ascending id order (the stock
        // seam's order), so a name and the stock it maps to cannot change
        // between this lookup and the reservation. A shared name uses the
        // oldest type (D36).
        const types = await tx.rows<{ id: string; name: string; seq: number; seated: boolean }>(
          'SELECT id, name, seq, seated FROM ticket_types WHERE event_id = $1 ORDER BY id FOR UPDATE',
          [eventId],
        );
        types.sort((a, b) => a.seq - b.seq);
        const typeByName = new Map<string, string>();
        for (const t of types) if (!typeByName.has(t.name)) typeByName.set(t.name, t.id);
        // A seated ticket type cannot be imported into: a row has no seat (Addendum B).
        const seatedTypes = new Set(types.filter((t) => t.seated).map((t) => t.id));

        const rowErrors = [...shapeErrors];
        const rows: ValidRow[] = [];
        for (const c of candidates) {
          const ticketTypeId = typeByName.get(c.typeName);
          if (ticketTypeId && seatedTypes.has(ticketTypeId)) {
            rowErrors.push({ row: c.row, reason: 'ticket_type is a seated ticket type, which cannot be imported' });
          } else if (ticketTypeId) rows.push({ email: c.email, name: c.name, ticketTypeId });
          else rowErrors.push({ row: c.row, reason: 'ticket_type is not a ticket type of this event' });
        }
        rowErrors.sort((a, b) => a.row - b.row);
        if (rows.length === 0) return { valid: rows, errors: rowErrors };

        const units = new Map<string, number>();
        for (const r of rows) units.set(r.ticketTypeId, (units.get(r.ticketTypeId) ?? 0) + 1);
        const typeIds = [...units.keys()].sort();
        // A hold whose expires_at has passed is free now (D29), even before the
        // sweeper runs. Every ticket type of the event is locked, and an order
        // holds types of one event only, so every lapsed order here is released
        // (its unit going to the waitlist first) before stock is reserved.
        await releaseLapsedHolds(tx, types.map((t) => t.id).sort());
        // Stock through the seam, ticket types in ascending id order.
        for (const id of typeIds) {
          if (!(await reserveStock(tx, id, units.get(id) as number, 'sold'))) {
            throw conflict('sold_out', 'Not enough tickets remain for this import');
          }
        }

        // One statement for every ticket, in file order.
        await tx.query(
          `INSERT INTO tickets (event_id, ticket_type_id, holder_email, holder_name, code, price_cents)
           SELECT $1, r.ticket_type_id, r.holder_email, r.holder_name, r.code, 0
             FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[])
                  WITH ORDINALITY AS r (ticket_type_id, holder_email, holder_name, code, n)
            ORDER BY r.n`,
          [
            eventId,
            rows.map((r) => r.ticketTypeId),
            rows.map((r) => r.email),
            rows.map((r) => r.name),
            rows.map(() => newTicketCode()),
          ],
        );
        return { valid: rows, errors: rowErrors };
      });
      return ok({ imported: valid.length, errors });
    },
  });
}
