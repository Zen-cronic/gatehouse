import type { FastifyInstance, FastifyRequest } from 'fastify';
import { db } from '../../db/pool';
import type { Queryable, Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, notFound, validationError } from '../../http/errors';
import { ANY_MEMBER, OWNER_ONLY, created, ok, orgRoute, publicRoute } from '../../http/route';
import type { EventRow, TicketTypeRow } from '../../shared/rows';
import { serializeEvent, serializeTicketType } from '../../shared/serializers';
import { stockIncreased } from '../../shared/stock';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { lockTicketTypes, releaseLapsedHolds } from '../orders';
import { runEventCancelHandler } from './cancellation';
import {
  checkSalesWindow,
  createEventBody,
  createTicketTypeBody,
  publicListQuery,
  resolveEventTimes,
  updateEventBody,
  updateTicketTypeBody,
} from './inputs';

// The events module: events, ticket types and the public event routes.

export { setEventCancelHandler } from './cancellation';
export type { EventCancelHandler } from './cancellation';

async function loadEvent(orgId: string, eventId: string): Promise<EventRow> {
  const event = await db.maybeOne<EventRow>('SELECT * FROM events WHERE id = $1 AND org_id = $2', [eventId, orgId]);
  if (!event) throw notFound();
  return event;
}

async function loadTicketType(eventId: string, ticketTypeId: string): Promise<TicketTypeRow> {
  const row = await db.maybeOne<TicketTypeRow>('SELECT * FROM ticket_types WHERE id = $1 AND event_id = $2', [
    ticketTypeId,
    eventId,
  ]);
  if (!row) throw notFound();
  return row;
}

/**
 * Units held by pending orders of the event whose hold has lapsed, by ticket
 * type. Until the sweeper or a write releases them they are still in `held`,
 * but D29 says they no longer count.
 */
async function lapsedHolds(q: Queryable, eventId: string): Promise<Map<string, number>> {
  const rows = await q.rows<{ ticket_type_id: string; units: number }>(
    `SELECT i.ticket_type_id, sum(i.quantity)::int AS units
       FROM orders o
       JOIN order_items i ON i.order_id = o.id
      WHERE o.status = 'pending' AND o.expires_at <= statement_timestamp() AND o.event_id = $1
      GROUP BY i.ticket_type_id`,
    [eventId],
  );
  return new Map(rows.map((row) => [row.ticket_type_id, row.units]));
}

/** A ticket type as it stands now: lapsed holds are not counted in `held`, so not in `remaining`. */
function withoutLapsed(row: TicketTypeRow, lapsed: Map<string, number>): TicketTypeRow {
  const units = lapsed.get(row.id) ?? 0;
  return units === 0 ? row : { ...row, held: Math.max(0, row.held - units) };
}

/**
 * `{event, ticket_types}` read from one snapshot, so the two always belong to
 * the same moment. `scope` is the org for the member route, or 'published'
 * for the public route. An event that left the scope since stage 2 is a 404.
 */
async function eventDetail(eventId: string, scope: { orgId: string } | 'published') {
  return withTransaction(
    async (tx) => {
      const event =
        scope === 'published'
          ? await tx.maybeOne<EventRow>(`SELECT * FROM events WHERE id = $1 AND status = 'published'`, [eventId])
          : await tx.maybeOne<EventRow>('SELECT * FROM events WHERE id = $1 AND org_id = $2', [eventId, scope.orgId]);
      if (!event) throw notFound();
      const ticketTypes = await tx.rows<TicketTypeRow>('SELECT * FROM ticket_types WHERE event_id = $1 ORDER BY seq', [
        eventId,
      ]);
      const lapsed = await lapsedHolds(tx, eventId);
      return {
        event: serializeEvent(event),
        ticket_types: ticketTypes.map((row) => serializeTicketType(withoutLapsed(row, lapsed))),
      };
    },
    { isolation: 'repeatable read' },
  );
}

/**
 * Publish and cancel take no body. Nothing, whitespace or `{}` is accepted;
 * anything else (malformed JSON, a field, an array) is 400 (D2, D6). Runs in
 * the handler, so after the 401, 404 and 403 checks and before any change.
 */
function refuseBody(req: FastifyRequest): void {
  const bytes = req.body;
  if (bytes === undefined || bytes === null) return;
  if (!Buffer.isBuffer(bytes)) throw validationError('This request takes no body');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  } catch {
    throw validationError('This request takes no body');
  }
  if (text === '') return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw validationError('The body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || Object.keys(parsed).length > 0) {
    throw validationError('This request takes no body');
  }
}

/**
 * Locks the event row for a change to the event itself. NO KEY UPDATE lets
 * rows that reference the event (orders, tickets) still be inserted.
 */
function lockEventForUpdate(tx: Tx, eventId: string): Promise<EventRow> {
  return tx.one<EventRow>('SELECT * FROM events WHERE id = $1 FOR NO KEY UPDATE', [eventId]);
}

/** Locks the event row against a status change while its ticket types are written. */
function lockEventForShare(tx: Tx, eventId: string): Promise<EventRow> {
  return tx.one<EventRow>('SELECT * FROM events WHERE id = $1 FOR SHARE', [eventId]);
}

function refuseIfCancelled(event: EventRow): void {
  if (event.status === 'cancelled') throw conflict('event_cancelled', 'The event is cancelled');
}

export function register(app: FastifyInstance): void {
  // POST /api/orgs/{orgId}/events
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/events',
    roles: ANY_MEMBER,
    body: createEventBody,
    handler: async (ctx) => {
      const body = ctx.body;
      const { startsAt, endsAt } = resolveEventTimes(body.timezone, body.starts_at_local, body.ends_at_local);
      const event = await db.one<EventRow>(
        `INSERT INTO events (org_id, title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [ctx.org.id, body.title, body.description, body.timezone, body.starts_at_local, body.ends_at_local, startsAt, endsAt],
      );
      return created({ event: serializeEvent(event) });
    },
  });

  // GET /api/orgs/{orgId}/events
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/events',
    roles: ANY_MEMBER,
    paginated: true,
    handler: async (ctx) => {
      const rows = await db.rows<EventRow>(
        'SELECT * FROM events WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
        [ctx.org.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, serializeEvent));
    },
  });

  // GET /api/orgs/{orgId}/events/{eventId}
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/events/:eventId',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.org.id, ctx.params.eventId as string) }),
    handler: async (ctx) => ok(await eventDetail(ctx.res.event.id, { orgId: ctx.org.id })),
  });

  // PATCH /api/orgs/{orgId}/events/{eventId}
  orgRoute(app, {
    method: 'PATCH',
    path: '/api/orgs/:orgId/events/:eventId',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.org.id, ctx.params.eventId as string) }),
    body: updateEventBody,
    handler: async (ctx) => {
      const body = ctx.body;
      const updated = await withTransaction(async (tx) => {
        const event = await lockEventForUpdate(tx, ctx.res.event.id);
        // D22: the merged result is validated, so a new zone alone keeps the
        // stored local times and moves the UTC times (and can land in a gap).
        const timezone = body.timezone ?? event.timezone;
        const startsLocal = body.starts_at_local ?? event.starts_at_local;
        const endsLocal = body.ends_at_local ?? event.ends_at_local;
        const timesChanged =
          body.timezone !== undefined || body.starts_at_local !== undefined || body.ends_at_local !== undefined;
        const times = timesChanged
          ? resolveEventTimes(timezone, startsLocal, endsLocal)
          : { startsAt: event.starts_at, endsAt: event.ends_at };
        // D23: every 400 comes first, then event_cancelled before any other 409.
        refuseIfCancelled(event);
        return tx.one<EventRow>(
          `UPDATE events
              SET title = $2, description = $3, timezone = $4, starts_at_local = $5, ends_at_local = $6,
                  starts_at = $7, ends_at = $8
            WHERE id = $1
            RETURNING *`,
          [
            event.id,
            body.title ?? event.title,
            body.description ?? event.description,
            timezone,
            startsLocal,
            endsLocal,
            times.startsAt,
            times.endsAt,
          ],
        );
      });
      return ok({ event: serializeEvent(updated) });
    },
  });

  // POST /api/orgs/{orgId}/events/{eventId}/publish
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/events/:eventId/publish',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.org.id, ctx.params.eventId as string) }),
    handler: async (ctx) => {
      refuseBody(ctx.req);
      const published = await withTransaction(async (tx) => {
        const event = await lockEventForUpdate(tx, ctx.res.event.id);
        refuseIfCancelled(event);
        if (event.status === 'published') return event;
        const hasTicketType = await tx.maybeOne('SELECT 1 FROM ticket_types WHERE event_id = $1 LIMIT 1', [event.id]);
        if (!hasTicketType) throw conflict('no_ticket_types', 'Add a ticket type before publishing the event');
        return tx.one<EventRow>(
          `UPDATE events SET status = 'published', published_at = now() WHERE id = $1 RETURNING *`,
          [event.id],
        );
      });
      return ok({ event: serializeEvent(published) });
    },
  });

  // POST /api/orgs/{orgId}/events/{eventId}/cancel
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/events/:eventId/cancel',
    roles: OWNER_ONLY,
    load: async (ctx) => ({ event: await loadEvent(ctx.org.id, ctx.params.eventId as string) }),
    handler: async (ctx) => {
      refuseBody(ctx.req);
      const cancelled = await withTransaction(async (tx) => {
        const event = await lockEventForUpdate(tx, ctx.res.event.id);
        refuseIfCancelled(event);
        const updated = await tx.one<EventRow>(
          `UPDATE events SET status = 'cancelled', cancelled_at = now() WHERE id = $1 RETURNING *`,
          [event.id],
        );
        // Tickets, orders, refunds, the ledger and the waitlist (D33).
        await runEventCancelHandler(tx, updated);
        // event.cancelled is created last.
        await enqueueWebhookEvent(tx, {
          orgId: updated.org_id,
          type: 'event.cancelled',
          data: { event: serializeEvent(updated) },
        });
        return updated;
      });
      return ok({ event: serializeEvent(cancelled) });
    },
  });

  // POST /api/orgs/{orgId}/events/{eventId}/ticket-types
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/events/:eventId/ticket-types',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.org.id, ctx.params.eventId as string) }),
    body: createTicketTypeBody,
    handler: async (ctx) => {
      const body = ctx.body;
      checkSalesWindow(body.sales_start, body.sales_end);
      const ticketType = await withTransaction(async (tx) => {
        const event = await lockEventForShare(tx, ctx.res.event.id);
        refuseIfCancelled(event);
        return tx.one<TicketTypeRow>(
          `INSERT INTO ticket_types (event_id, name, price_cents, quantity, max_per_order, sales_start, sales_end)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [event.id, body.name, body.price_cents, body.quantity, body.max_per_order, body.sales_start, body.sales_end],
        );
      });
      return created({ ticket_type: serializeTicketType(ticketType) });
    },
  });

  // PATCH /api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}
  orgRoute(app, {
    method: 'PATCH',
    path: '/api/orgs/:orgId/events/:eventId/ticket-types/:ttId',
    roles: ANY_MEMBER,
    load: async (ctx) => {
      const event = await loadEvent(ctx.org.id, ctx.params.eventId as string);
      return { event, ticketType: await loadTicketType(event.id, ctx.params.ttId as string) };
    },
    body: updateTicketTypeBody,
    handler: async (ctx) => {
      const body = ctx.body;
      const updated = await withTransaction(async (tx) => {
        // The orders module's lock order: the event, then ticket types in
        // ascending id. Lapsed orders that hold this ticket type may hold
        // others too, so those are locked with it and the holds released
        // before stock is compared (D29, V6).
        const event = await lockEventForShare(tx, ctx.res.event.id);
        const ticketTypeId = ctx.res.ticketType.id;
        const sharing = await tx.rows<{ id: string }>(
          `SELECT DISTINCT other.ticket_type_id AS id
             FROM orders o
             JOIN order_items mine ON mine.order_id = o.id AND mine.ticket_type_id = $1
             JOIN order_items other ON other.order_id = o.id
            WHERE o.status = 'pending' AND o.expires_at <= statement_timestamp()`,
          [ticketTypeId],
        );
        const lockIds = [...new Set([ticketTypeId, ...sharing.map((row) => row.id)])].sort();
        await lockTicketTypes(tx, lockIds, event.id);
        await releaseLapsedHolds(tx, lockIds);
        // A hold that lapsed after the locks were taken is not counted either.
        const lapsed = await lapsedHolds(tx, event.id);
        const current = withoutLapsed(
          await tx.one<TicketTypeRow>('SELECT * FROM ticket_types WHERE id = $1', [ticketTypeId]),
          lapsed,
        );
        const salesStart = body.sales_start === undefined ? current.sales_start : body.sales_start;
        const salesEnd = body.sales_end === undefined ? current.sales_end : body.sales_end;
        checkSalesWindow(salesStart, salesEnd);
        refuseIfCancelled(event);
        const quantity = body.quantity ?? current.quantity;
        if (quantity < current.held + current.sold) {
          throw conflict('quantity_below_sold', 'quantity is below the tickets sold or held by pending orders');
        }
        const row = await tx.one<TicketTypeRow>(
          `UPDATE ticket_types
              SET name = $2, price_cents = $3, quantity = $4, max_per_order = $5, sales_start = $6, sales_end = $7
            WHERE id = $1
            RETURNING *`,
          [
            current.id,
            body.name ?? current.name,
            body.price_cents ?? current.price_cents,
            quantity,
            body.max_per_order ?? current.max_per_order,
            salesStart,
            salesEnd,
          ],
        );
        if (quantity <= current.quantity) return withoutLapsed(row, lapsed);
        // New units go to the waitlist first (D34), under this transaction's
        // lock, so no other order can take them; then read the row again.
        await stockIncreased(tx, row.id);
        return withoutLapsed(await tx.one<TicketTypeRow>('SELECT * FROM ticket_types WHERE id = $1', [row.id]), lapsed);
      });
      return ok({ ticket_type: serializeTicketType(updated) });
    },
  });

  // GET /api/events
  publicRoute(app, {
    method: 'GET',
    path: '/api/events',
    query: publicListQuery,
    paginated: true,
    handler: async (ctx) => {
      const { after, limit } = ctx.page;
      const rows =
        ctx.query.org === undefined
          ? await db.rows<EventRow>(
              `SELECT * FROM events WHERE status = 'published' AND seq > $1 ORDER BY seq LIMIT $2`,
              [after, limit + 1],
            )
          : await db.rows<EventRow>(
              `SELECT e.*
                 FROM events e
                 JOIN orgs o ON o.id = e.org_id
                WHERE o.slug = $1 AND e.status = 'published' AND e.seq > $2
                ORDER BY e.seq
                LIMIT $3`,
              [ctx.query.org, after, limit + 1],
            );
      return ok(ctx.paginate(rows, serializeEvent));
    },
  });

  // GET /api/events/{eventId}
  publicRoute(app, {
    method: 'GET',
    path: '/api/events/:eventId',
    load: async (ctx) => {
      // Drafts and cancelled events do not exist on the public routes.
      const event = await db.maybeOne<EventRow>(`SELECT * FROM events WHERE id = $1 AND status = 'published'`, [
        ctx.params.eventId,
      ]);
      if (!event) throw notFound();
      return { event };
    },
    handler: async (ctx) => ok(await eventDetail(ctx.res.event.id, 'published')),
  });
}
