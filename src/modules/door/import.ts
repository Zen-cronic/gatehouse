import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { AppError, conflict, notFound, payloadTooLarge, validationError } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute } from '../../http/route';
import { isStorableText, v } from '../../http/validate';
import { newTicketCode } from '../../shared/ids';
import { reserveStock } from '../../shared/stock';
import { CsvSyntaxError, parseCsv } from './csv';
import { loadOrgEvent } from './load';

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
      let records;
      try {
        records = parseCsv(decode(ctx.file.data));
      } catch (err) {
        if (err instanceof CsvSyntaxError) throw validationError('The file is not valid CSV');
        throw err;
      }
      // Blank lines are skipped and not counted (D36).
      const lines = records.filter((r) => !r.blank);
      const header = lines[0];
      if (!header) throw validationError('The file must start with a header row');
      const at = readHeader(header.cells);
      const dataRows = lines.slice(1);
      if (dataRows.length > MAX_IMPORT_ROWS) {
        throw payloadTooLarge(`The file has more than ${MAX_IMPORT_ROWS} data rows`);
      }

      // Ticket type names of this event; a shared name uses the oldest (D36).
      const types = await db.rows<{ id: string; name: string }>(
        'SELECT id, name FROM ticket_types WHERE event_id = $1 ORDER BY seq',
        [eventId],
      );
      const typeByName = new Map<string, string>();
      for (const t of types) if (!typeByName.has(t.name)) typeByName.set(t.name, t.id);

      const valid: ValidRow[] = [];
      const errors: RowError[] = [];
      dataRows.forEach((line, index) => {
        const row = index + 1;
        if (line.cells.length !== COLUMNS.length) {
          errors.push({ row, reason: `The row must have ${COLUMNS.length} columns` });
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
          errors.push({ row, reason: 'email must be an email address' });
          return;
        }
        if (name.trim() === '') {
          errors.push({ row, reason: 'name must not be empty' });
          return;
        }
        if (codePoints(name) > NAME_MAX || !isStorableText(name)) {
          errors.push({ row, reason: `name must be at most ${NAME_MAX} characters` });
          return;
        }
        const ticketTypeId = typeByName.get(typeName);
        if (!ticketTypeId) {
          errors.push({ row, reason: 'ticket_type is not a ticket type of this event' });
          return;
        }
        valid.push({ email, name, ticketTypeId });
      });

      await withTransaction(async (tx) => {
        // Shares the event row with other imports and waits for a cancellation.
        const event = await tx.maybeOne<{ status: string }>(
          'SELECT status FROM events WHERE id = $1 AND org_id = $2 FOR SHARE',
          [eventId, ctx.org.id],
        );
        if (!event) throw notFound();
        if (event.status === 'cancelled') throw conflict('event_cancelled', 'The event is cancelled');
        if (valid.length === 0) return;

        // Stock through the seam, ticket types in ascending id order.
        const units = new Map<string, number>();
        for (const r of valid) units.set(r.ticketTypeId, (units.get(r.ticketTypeId) ?? 0) + 1);
        for (const id of [...units.keys()].sort()) {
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
            valid.map((r) => r.ticketTypeId),
            valid.map((r) => r.email),
            valid.map((r) => r.name),
            valid.map(() => newTicketCode()),
          ],
        );
      });
      return ok({ imported: valid.length, errors });
    },
  });
}
