import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import type { Queryable, Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, forbidden, notFound, validationError } from '../../http/errors';
import { ANY_MEMBER, OWNER_ONLY, created, ok, orgRoute, publicRoute } from '../../http/route';
import { canSee, coveredEventsSql, leads, lockAccess } from '../../shared/access';
import type { Access } from '../../shared/access';
import type { EventRow, Role, TicketTypeRow } from '../../shared/rows';
import { serializeEvent, serializeTicketType } from '../../shared/serializers';
import { stockIncreased } from '../../shared/stock';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { lockEventTicketTypes, queueOnEvent, releaseLapsedHolds } from '../orders';
import { createSeats } from '../seats/store';
import { runEventCancelHandler } from './cancellation';
import {
  checkSalesWindow,
  createEventBody,
  createTicketTypeBody,
  publicListQuery,
  resolveEventTimes,
  ticketTypeStock,
  updateEventBody,
  updateTicketTypeBody,
} from './inputs';

// The events module: events, ticket types and the public event routes.

export { setEventCancelHandler } from './cancellation';
export type { EventCancelHandler } from './cancellation';

/** Stage 2: the event named by the path, in the path's org, and visible to the caller (rule 8). */
async function loadEvent(access: Access, eventId: string): Promise<EventRow> {
  const event = await db.maybeOne<EventRow>('SELECT * FROM events WHERE id = $1 AND org_id = $2', [
    eventId,
    access.orgId,
  ]);
  if (!event || !canSee(access, event.team_id)) throw notFound();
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
 * Units that lapsed holds free for sale, by ticket type, as of `at`. A lapsed
 * hold is still in `held` until the sweeper or a write releases it, but D29
 * says it no longer counts. Released units go to the waitlist first (D34), so
 * only the units left over after one per waiting buyer are free.
 */
async function freedByLapsedHolds(q: Queryable, eventId: string, at: Date): Promise<Map<string, number>> {
  const rows = await q.rows<{ ticket_type_id: string; units: number; waiting: number }>(
    `SELECT i.ticket_type_id,
            sum(i.quantity)::int AS units,
            (SELECT count(*)::int FROM waitlist_entries w WHERE w.ticket_type_id = i.ticket_type_id) AS waiting
       FROM orders o
       JOIN order_items i ON i.order_id = o.id
      WHERE o.status = 'pending' AND o.expires_at <= $2 AND o.event_id = $1
      GROUP BY i.ticket_type_id`,
    [eventId, at],
  );
  return new Map(rows.map((row) => [row.ticket_type_id, Math.max(0, row.units - row.waiting)]));
}

/** A ticket type as it stands at the snapshot: freed units are not counted in `held`, so they are in `remaining`. */
function withFreedUnits(row: TicketTypeRow, freed: Map<string, number>): TicketTypeRow {
  const units = freed.get(row.id) ?? 0;
  return units === 0 ? row : { ...row, held: Math.max(0, row.held - units) };
}

/**
 * Inside a write transaction, after `lockAccess` and the event lock: the
 * caller must still see the event (rule 8: 404) and hold the route's role
 * (403). `lockAccess` share-locks the caller's membership and the team tree,
 * so a removal, a role change or a team change waits for this write.
 */
function requireEventAccess(access: Access, event: EventRow, roles: readonly Role[]): void {
  if (!canSee(access, event.team_id)) throw notFound();
  if (!roles.includes(access.role)) throw forbidden();
}

/** A team named in a body must be a team of the org (A6). A lookup, not an access rule. */
async function requireTeamOfOrg(tx: Tx, orgId: string, teamId: string): Promise<void> {
  const team = await tx.maybeOne('SELECT 1 FROM teams WHERE id = $1 AND org_id = $2', [teamId, orgId]);
  if (!team) throw notFound();
}

/**
 * `{event, ticket_types}` read from one snapshot, so the two always belong to
 * the same moment. `scope` is the org for the member route, or 'published'
 * for the public route. An event that left the scope since stage 2 is a 404.
 */
async function eventDetail(eventId: string, scope: { access: Access } | 'published') {
  return withTransaction(
    async (tx) => {
      // The first statement fixes the snapshot; its start time is the moment
      // the hold expiries are measured at.
      type Snapshot = EventRow & { snapshot_at: Date };
      const event =
        scope === 'published'
          ? await tx.maybeOne<Snapshot>(
              `SELECT *, statement_timestamp() AS snapshot_at FROM events WHERE id = $1 AND status = 'published'`,
              [eventId],
            )
          : await (() => {
              // Still a member who may see the event, at the moment of the snapshot (rule 8).
              const seen = coveredEventsSql(scope.access, 'team_id', 3);
              return tx.maybeOne<Snapshot>(
                `SELECT *, statement_timestamp() AS snapshot_at FROM events WHERE id = $1 AND org_id = $2 AND ${seen.sql}`,
                [eventId, scope.access.orgId, ...seen.params],
              );
            })();
      if (!event) throw notFound();
      const ticketTypes = await tx.rows<TicketTypeRow>('SELECT * FROM ticket_types WHERE event_id = $1 ORDER BY seq', [
        eventId,
      ]);
      const freed = await freedByLapsedHolds(tx, eventId, event.snapshot_at);
      return {
        event: serializeEvent(event),
        ticket_types: ticketTypes.map((row) => serializeTicketType(withFreedUnits(row, freed))),
      };
    },
    { isolation: 'repeatable read' },
  );
}


/**
 * Locks the event row for a change to the event itself. NO KEY UPDATE lets
 * rows that reference the event (orders, tickets) still be inserted.
 */
async function lockEventForUpdate(tx: Tx, eventId: string): Promise<EventRow> {
  // First in line ahead of later orders, so a steady stream of them cannot
  // keep this change waiting (see queueOnEvent in the orders module).
  await queueOnEvent(tx, eventId, 'exclusive');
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
      const event = await withTransaction(async (tx) => {
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        if (!ANY_MEMBER.includes(access.role)) throw forbidden();
        if (body.team_id !== null) {
          // A6: another org's team or none at all is 404; staff in teams may
          // only give the event a team they cover (staff in no team cover all).
          await requireTeamOfOrg(tx, ctx.org.id, body.team_id);
          if (!canSee(access, body.team_id)) throw forbidden();
        }
        return tx.one<EventRow>(
          `INSERT INTO events (org_id, title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at, team_id, tax_rate_bps)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [
            ctx.org.id,
            body.title,
            body.description,
            body.timezone,
            body.starts_at_local,
            body.ends_at_local,
            startsAt,
            endsAt,
            body.team_id,
            body.tax_rate_bps,
          ],
        );
      });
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
      // Only the events the caller may see (rule 8), decided in this statement.
      const seen = coveredEventsSql(ctx.access, 'team_id', 4);
      const rows = await db.rows<EventRow>(
        `SELECT * FROM events WHERE org_id = $1 AND seq > $2 AND ${seen.sql} ORDER BY seq LIMIT $3`,
        [ctx.org.id, ctx.page.after, ctx.page.limit + 1, ...seen.params],
      );
      return ok(ctx.paginate(rows, serializeEvent));
    },
  });

  // GET /api/orgs/{orgId}/events/{eventId}
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/events/:eventId',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.access, ctx.params.eventId as string) }),
    handler: async (ctx) => ok(await eventDetail(ctx.res.event.id, { access: ctx.access })),
  });

  // PATCH /api/orgs/{orgId}/events/{eventId}
  orgRoute(app, {
    method: 'PATCH',
    path: '/api/orgs/:orgId/events/:eventId',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.access, ctx.params.eventId as string) }),
    body: updateEventBody,
    handler: async (ctx) => {
      const body = ctx.body;
      const updated = await withTransaction(async (tx) => {
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        const event = await lockEventForUpdate(tx, ctx.res.event.id);
        requireEventAccess(access, event, ANY_MEMBER);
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
        // Moving the event to another team (A7: the current value is no change).
        const teamId = body.team_id === undefined ? event.team_id : body.team_id;
        if (teamId !== event.team_id) {
          if (teamId !== null) await requireTeamOfOrg(tx, ctx.org.id, teamId);
          // The owner, or a lead of both the current and the new team; a lead
          // cannot take the team away, and nobody leads "no team" (A8).
          const allowed = access.role === 'owner' || (leads(access, event.team_id) && leads(access, teamId));
          if (!allowed) throw forbidden();
        }
        // D23: every 400 comes first, then event_cancelled before any other 409.
        refuseIfCancelled(event);
        return tx.one<EventRow>(
          `UPDATE events
              SET title = $2, description = $3, timezone = $4, starts_at_local = $5, ends_at_local = $6,
                  starts_at = $7, ends_at = $8, team_id = $9, tax_rate_bps = $10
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
            teamId,
            // A new rate prices orders created from now on. Orders that exist keep their amounts (B1).
            body.tax_rate_bps ?? event.tax_rate_bps,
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
    emptyBody: true,
    load: async (ctx) => ({ event: await loadEvent(ctx.access, ctx.params.eventId as string) }),
    handler: async (ctx) => {
      const published = await withTransaction(async (tx) => {
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        const event = await lockEventForUpdate(tx, ctx.res.event.id);
        requireEventAccess(access, event, ANY_MEMBER);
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
    emptyBody: true,
    load: async (ctx) => ({ event: await loadEvent(ctx.access, ctx.params.eventId as string) }),
    handler: async (ctx) => {
      const cancelled = await withTransaction(async (tx) => {
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        const event = await lockEventForUpdate(tx, ctx.res.event.id);
        requireEventAccess(access, event, OWNER_ONLY);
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
          eventId: updated.id,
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
    load: async (ctx) => ({ event: await loadEvent(ctx.access, ctx.params.eventId as string) }),
    body: createTicketTypeBody,
    handler: async (ctx) => {
      const body = ctx.body;
      // A quantity, or named seats whose number is the quantity (Addendum B).
      const stock = ticketTypeStock(body);
      checkSalesWindow(body.sales_start, body.sales_end);
      const ticketType = await withTransaction(async (tx) => {
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        const event = await lockEventForShare(tx, ctx.res.event.id);
        requireEventAccess(access, event, ANY_MEMBER);
        refuseIfCancelled(event);
        const row = await tx.one<TicketTypeRow>(
          `INSERT INTO ticket_types (event_id, name, price_cents, quantity, max_per_order, sales_start, sales_end, fee_cents, seated)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING *`,
          [
            event.id,
            body.name,
            body.price_cents,
            stock.quantity,
            body.max_per_order,
            body.sales_start,
            body.sales_end,
            body.fee_cents,
            stock.seats !== null,
          ],
        );
        if (stock.seats !== null) await createSeats(tx, row.id, stock.seats);
        return row;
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
      const event = await loadEvent(ctx.access, ctx.params.eventId as string);
      return { event, ticketType: await loadTicketType(event.id, ctx.params.ttId as string) };
    },
    body: updateTicketTypeBody,
    handler: async (ctx) => {
      const body = ctx.body;
      const updated = await withTransaction(async (tx) => {
        // The orders module's lock order: the caller's membership, the event,
        // then every ticket type of the event in ascending id, so the lapsed
        // holds can be released before stock is compared (D29, V6).
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        const event = await lockEventForShare(tx, ctx.res.event.id);
        requireEventAccess(access, event, ANY_MEMBER);
        const ticketTypeId = ctx.res.ticketType.id;
        const allTicketTypes = await lockEventTicketTypes(tx, event.id);
        // An order holds ticket types of one event only, so with all of them
        // locked no lapsed order is skipped: every lapsed unit leaves the
        // stored counter that the check and the UPDATE use (V6).
        await releaseLapsedHolds(tx, allTicketTypes.map((row) => row.id), { locked: true });
        const current = await tx.one<TicketTypeRow>('SELECT * FROM ticket_types WHERE id = $1', [ticketTypeId]);
        const salesStart = body.sales_start === undefined ? current.sales_start : body.sales_start;
        const salesEnd = body.sales_end === undefined ? current.sales_end : body.sales_end;
        checkSalesWindow(salesStart, salesEnd);
        // The seats of a seated ticket type are fixed, and so is their number.
        if (current.seated && body.quantity !== undefined) {
          throw validationError('quantity cannot be changed on a seated ticket type');
        }
        refuseIfCancelled(event);
        const quantity = body.quantity ?? current.quantity;
        if (quantity < current.held + current.sold) {
          throw conflict('quantity_below_sold', 'quantity is below the tickets sold or held by pending orders');
        }
        const row = await tx.one<TicketTypeRow>(
          `UPDATE ticket_types
              SET name = $2, price_cents = $3, quantity = $4, max_per_order = $5, sales_start = $6, sales_end = $7,
                  fee_cents = $8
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
            // Like the price, a new fee applies to orders created from now on (B1).
            body.fee_cents ?? current.fee_cents,
          ],
        );
        if (quantity <= current.quantity) return row;
        // New units go to the waitlist first (D34), under this transaction's
        // lock, so no other order can take them; then read the row again.
        await stockIncreased(tx, row.id);
        return tx.one<TicketTypeRow>('SELECT * FROM ticket_types WHERE id = $1', [row.id]);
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
