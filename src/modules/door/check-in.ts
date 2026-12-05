import type { FastifyInstance } from 'fastify';
import { withTransaction } from '../../db/tx';
import { conflict, notFound } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute } from '../../http/route';
import { v } from '../../http/validate';
import type { TicketRow } from '../../shared/rows';
import { serializeTicket, serializeTicketWithoutCode } from '../../shared/serializers';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { queueOnEvent } from '../orders';
import { assertCanSee, loadOrgEvent, lockDoorAccess } from './load';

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
        // The caller's access as it is now (membership, role and teams), and
        // the event's team under a share lock, so a removal or a team change
        // is ordered against this check-in. A code of an event the caller
        // cannot see is the same 404 as an unknown code.
        const access = await lockDoorAccess(tx, ctx.org.id, ctx.user.id, ANY_MEMBER);
        // Its turn in the event's queue before the row lock, so a busy door cannot starve a change to the event.
        await queueOnEvent(tx, eventId, 'shared');
        const scoped = await tx.maybeOne<{ team_id: string | null }>(
          'SELECT team_id FROM events WHERE id = $1 AND org_id = $2 FOR SHARE',
          [eventId, ctx.org.id],
        );
        if (!scoped) throw notFound();
        assertCanSee(access, scoped.team_id);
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
            eventId: admitted.event_id,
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
