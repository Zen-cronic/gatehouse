import type { FastifyInstance } from 'fastify';
import { withTransaction } from '../../db/tx';
import { conflict, notFound } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute } from '../../http/route';
import { v } from '../../http/validate';
import type { Role, TicketRow } from '../../shared/rows';
import { serializeTicket, serializeTicketWithoutCode } from '../../shared/serializers';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { loadOrgEvent } from './load';

// Check-in by ticket code. The state change is one conditional UPDATE, so
// any number of scanners sending the same code at once admit the ticket
// exactly once: the row lock makes the others re-read the row, see it is no
// longer valid, and update nothing.

/** Ticket codes are base64url (newTicketCode); anything else names no ticket. */
const CODE_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;

export function registerCheckInRoutes(app: FastifyInstance): void {
  // POST /api/orgs/{orgId}/events/{eventId}/check-in
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/events/:eventId/check-in',
    roles: ANY_MEMBER,
    load: loadOrgEvent,
    body: v.object({ code: v.string({ min: 1, max: 1000 }) }),
    handler: async (ctx) => {
      const code = ctx.body.code;
      // A code that cannot be a ticket code is unknown, with no database lookup.
      if (!CODE_SHAPE.test(code)) throw notFound();
      const eventId = ctx.res.event.id;

      const ticket = await withTransaction(async (tx) => {
        // The caller must still be a member when the ticket is marked. The
        // share lock orders this check-in against a removal or a role change:
        // a removal that committed first leaves no row (404); one that comes
        // later waits for this transaction.
        const member = await tx.maybeOne<{ role: Role }>(
          'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 FOR SHARE',
          [ctx.org.id, ctx.user.id],
        );
        if (!member || !ANY_MEMBER.includes(member.role)) throw notFound();
        const admitted = await tx.maybeOne<TicketRow>(
          `UPDATE tickets t
              SET status = 'checked_in', checked_in_at = date_trunc('second', now())
             FROM events e
            WHERE t.code = $1
              AND t.event_id = $2
              AND t.status = 'valid'
              AND e.id = t.event_id
              AND e.org_id = $3
              AND e.status <> 'cancelled'
           RETURNING t.*`,
          [code, eventId, ctx.org.id],
        );
        if (admitted) {
          await enqueueWebhookEvent(tx, {
            orgId: ctx.org.id,
            type: 'ticket.checked_in',
            data: { ticket: serializeTicketWithoutCode(admitted) },
          });
          return admitted;
        }
        // Nothing was admitted: say why, from the row as it is now.
        const current = await tx.maybeOne<{ status: string; event_status: string }>(
          `SELECT t.status, e.status AS event_status
             FROM tickets t
             JOIN events e ON e.id = t.event_id
            WHERE t.code = $1 AND t.event_id = $2 AND e.org_id = $3`,
          [code, eventId, ctx.org.id],
        );
        if (!current) throw notFound();
        // Every ticket of a cancelled event is void (D23).
        if (current.status === 'void' || current.event_status === 'cancelled') {
          throw conflict('ticket_void', 'The ticket is void');
        }
        if (current.status === 'checked_in') {
          throw conflict('already_checked_in', 'The ticket is already checked in');
        }
        // Not reachable: a valid ticket of a live event is admitted above.
        throw conflict('ticket_void', 'The ticket cannot be checked in');
      });
      return ok({ ticket: serializeTicket(ticket) });
    },
  });
}
