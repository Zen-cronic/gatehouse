import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import type { AuthUser } from '../../http/auth';
import { conflict, notFound, validationError } from '../../http/errors';
import { ok, userRoute } from '../../http/route';
import { v } from '../../http/validate';
import { newTicketCode } from '../../shared/ids';
import type { TicketRow } from '../../shared/rows';
import { serializeTicket, serializeTicketWithoutCode } from '../../shared/serializers';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { lockEvent } from '../orders';

// Ticket transfers (Addendum B, part 4). Judgment calls are in
// docs/decisions/transfers.md.
//
// Both routes belong to the ticket's current holder: the signed-in user whose
// email equals the ticket's holder_email, ignoring case (B6). Anyone else,
// the buyer of a ticket that was passed on and the org's owners and staff
// included, gets the same 404 as for an unknown id. Teams play no part (B7).
//
// Check order: 401, 404 (not the holder), 400 (the body), then inside the
// transaction 404 again (no longer the holder), 400 (to_email is the
// holder's own), and the 409s: ticket_void, ticket_checked_in,
// transfer_closed, transfer_limit_reached.
//
// Locks, in the order the orders and refunds modules take them: the event row
// shared (lockEvent), then the ticket row FOR UPDATE. A refund takes the event
// shared, ticket types, the order and then the ticket rows; a check-in takes
// only the ticket row (its conditional UPDATE); an event cancellation takes
// the event exclusively first. So a transfer never waits in a cycle with any
// of them, and on one ticket exactly one of them changes the row first.

/** At most this many transfers per ticket. */
export const MAX_TRANSFERS = 3;

/**
 * A recipient address: the shared email rule (D4), and then the common
 * internet form, so an address that cannot receive mail does not use up one
 * of the three transfers. Local part: dot-separated runs of letters, digits
 * and ! # $ % & ' * + / = ? ^ _ ` { | } ~ - (no quoted forms); domain:
 * labels of letters, digits and inner hyphens.
 */
const RECIPIENT = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const recipientEmail = v.custom<string>((value, reject) => {
  const email = v.email().parse(value, 'to_email');
  if (!RECIPIENT.test(email)) reject('must be an email address that can receive mail');
  return email;
});
const transferBody = v.object({ to_email: recipientEmail });

/**
 * Stage 2: the ticket, if the caller holds it now. Emails are stored
 * lower-cased (users and tickets both have a CHECK for it), so the match
 * ignores case and still uses the holder index.
 */
async function loadHeldTicket(user: AuthUser, ticketId: string): Promise<TicketRow> {
  const ticket = await db.maybeOne<TicketRow>('SELECT * FROM tickets WHERE id = $1 AND holder_email = lower($2)', [
    ticketId,
    user.email,
  ]);
  if (!ticket) throw notFound();
  return ticket;
}

interface Transferred {
  ticket: TicketRow;
}

async function transferTicket(tx: Tx, user: AuthUser, ticketId: string, eventId: string, toEmail: string): Promise<Transferred> {
  const event = await lockEvent(tx, eventId);
  if (!event) throw notFound();
  const holder = user.email.toLowerCase();
  // Only the caller's own ticket is locked. Someone who moved it first made
  // the caller no longer its holder: 404.
  const ticket = await tx.maybeOne<TicketRow>(
    'SELECT * FROM tickets WHERE id = $1 AND holder_email = $2 FOR UPDATE',
    [ticketId, holder],
  );
  if (!ticket) throw notFound();
  // The clock is read once the row is this transaction's, not when it began to wait.
  const { now } = await tx.one<{ now: Date }>('SELECT clock_timestamp() AS now');
  if (toEmail === ticket.holder_email) throw validationError('to_email must be another person\'s email');
  // A ticket of a cancelled event is void (D23).
  if (ticket.status === 'void' || event.status === 'cancelled') throw conflict('ticket_void', 'The ticket is void');
  if (ticket.status === 'checked_in') throw conflict('ticket_checked_in', 'The ticket is checked in');
  if (event.status !== 'published' || now.getTime() >= event.starts_at.getTime()) {
    throw conflict('transfer_closed', 'Transfers are closed for this event');
  }
  if (ticket.transfer_count >= MAX_TRANSFERS) {
    throw conflict('transfer_limit_reached', 'This ticket has been transferred the most times allowed');
  }
  const updated = await tx.one<TicketRow>(
    `UPDATE tickets
        SET holder_email = $2, code = $3, transfer_count = transfer_count + 1,
            -- Never the previous holder's name next to the new holder's
            -- email, and no account's name disclosed to the sender: empty.
            holder_name = ''
      WHERE id = $1 AND status = 'valid'
     RETURNING *`,
    [ticket.id, toEmail, newTicketCode()],
  );
  await enqueueWebhookEvent(tx, {
    orgId: event.org_id,
    eventId: event.id,
    type: 'ticket.transferred',
    data: { ticket: serializeTicketWithoutCode(updated), from_email: ticket.holder_email, to_email: toEmail },
  });
  return { ticket: updated };
}

/** The transfers module: a holder reads a ticket and passes it on. */
export function register(app: FastifyInstance): void {
  // GET /api/tickets/{ticketId}
  userRoute(app, {
    method: 'GET',
    path: '/api/tickets/:ticketId',
    load: (ctx) => loadHeldTicket(ctx.user, ctx.params.ticketId as string),
    handler: async (ctx) => ok({ ticket: serializeTicket(ctx.res) }),
  });

  // POST /api/tickets/{ticketId}/transfer
  userRoute(app, {
    method: 'POST',
    path: '/api/tickets/:ticketId/transfer',
    load: (ctx) => loadHeldTicket(ctx.user, ctx.params.ticketId as string),
    body: transferBody,
    handler: async (ctx) => {
      const result = await withTransaction((tx) =>
        transferTicket(tx, ctx.user, ctx.res.id, ctx.res.event_id, ctx.body.to_email),
      );
      // The answer goes to the previous holder: only the new holder and the
      // org's owners and staff may see the new code.
      return ok({ ticket: serializeTicketWithoutCode(result.ticket) });
    },
  });
}
