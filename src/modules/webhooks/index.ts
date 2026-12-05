import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { forbidden, notFound, validationError } from '../../http/errors';
import { ANY_MEMBER, created, noContent, ok, orgRoute } from '../../http/route';
import type { OrgGateContext } from '../../http/route';
import { isLeadAnywhere, lockAccess } from '../../shared/access';
import type { Access } from '../../shared/access';
import { v } from '../../http/validate';
import { newId, newWebhookSecret } from '../../shared/ids';
import { WEBHOOK_EVENT_TYPES } from '../../shared/rows';
import type { DeliveryAttemptRow, WebhookEventType, WebhookRow } from '../../shared/rows';
import { serializeDeliveryAttempt, serializeWebhook } from '../../shared/serializers';
import { checkUrlForRegistration, MAX_URL_LENGTH, UrlRejected } from './address-rules';
import { sealSecret } from './secret-box';
import { startDeliveryWorker } from './worker';

// The webhooks module: registration routes and the delivery worker. Who may
// use the routes (A11, A12): an org owner, who sees and manages every
// webhook of the org and creates `org`-scope webhooks; or a caller who leads
// at least one team, who creates `lead`-scope webhooks and sees and manages
// only those. Other staff, former leads included, get 403. Which events a
// `lead` webhook receives is decided by enqueueWebhookEvent. Address rules are in address-rules.ts, the pinned and signed HTTP
// attempt in sender.ts, the claim and retry loop in worker.ts.

type WebhookListRow = Pick<WebhookRow, 'id' | 'seq' | 'org_id' | 'url' | 'events' | 'created_at'>;

const WEBHOOK_COLUMNS = 'id, seq, org_id, url, events, created_at';

/** May this caller use the webhook routes at all? An owner, or a lead of some team. */
function mayManageWebhooks(access: Access): boolean {
  return access.role === 'owner' || isLeadAnywhere(access);
}

/**
 * The webhooks this caller manages: all of the org's for an owner, only
 * their own `lead` webhooks for a lead. Anyone else is looked up org-wide, so
 * the answer for them is the 403 of the route gate, not a 404 (D1).
 */
function visibleTo(access: Access, param: number): { sql: string; values: unknown[] } {
  if (access.role !== 'owner' && isLeadAnywhere(access)) {
    return { sql: ` AND scope = 'lead' AND created_by = $${param}`, values: [access.userId] };
  }
  return { sql: '', values: [] };
}

async function loadWebhook(ctx: OrgGateContext): Promise<WebhookListRow> {
  const only = visibleTo(ctx.access, 3);
  const row = await db.maybeOne<WebhookListRow>(
    `SELECT ${WEBHOOK_COLUMNS} FROM webhooks WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL${only.sql}`,
    [ctx.params.webhookId, ctx.org.id, ...only.values],
  );
  if (!row) throw notFound();
  return row;
}

function authorizeManager(ctx: OrgGateContext): void {
  if (!mayManageWebhooks(ctx.access)) throw forbidden();
}

/** Known event types, duplicates collapsed in first-seen order (D39). */
const eventsSchema = v.custom<WebhookEventType[]>((value, reject) => {
  if (!Array.isArray(value)) return reject('must be a list of event types');
  if (value.length === 0) reject('must not be empty');
  if (value.length > 50) reject('must have at most 50 items');
  const out: WebhookEventType[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !(WEBHOOK_EVENT_TYPES as readonly string[]).includes(entry)) {
      reject(`must hold only ${WEBHOOK_EVENT_TYPES.join(', ')}`);
    }
    if (!out.includes(entry as WebhookEventType)) out.push(entry as WebhookEventType);
  }
  return out;
});

export function register(app: FastifyInstance): void {
  // POST /api/orgs/{orgId}/webhooks
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/webhooks',
    roles: ANY_MEMBER,
    authorize: authorizeManager,
    body: v.object({
      url: v.string({ min: 1, max: MAX_URL_LENGTH }),
      events: eventsSchema,
    }),
    handler: async (ctx) => {
      try {
        await checkUrlForRegistration(ctx.body.url);
      } catch (err) {
        if (err instanceof UrlRejected) throw validationError(`url ${err.rule}`);
        throw err;
      }
      const id = newId();
      const secret = newWebhookSecret();
      const row = await withTransaction(async (tx) => {
        // The URL check above can take seconds (DNS). Read the caller's access
        // again, locked until the insert commits: removed 404, no longer an
        // owner or a lead 403. The scope is fixed by the role at this moment.
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        if (!mayManageWebhooks(access)) throw forbidden();
        const scope = access.role === 'owner' ? 'org' : 'lead';
        return tx.one<WebhookListRow>(
          `INSERT INTO webhooks (id, org_id, url, events, secret, created_by, scope)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING ${WEBHOOK_COLUMNS}`,
          [id, ctx.org.id, ctx.body.url, ctx.body.events, sealSecret(id, secret), ctx.user.id, scope],
        );
      });
      // The only response that carries the secret.
      return created({ webhook: serializeWebhook(row), secret });
    },
  });

  // GET /api/orgs/{orgId}/webhooks
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/webhooks',
    roles: ANY_MEMBER,
    authorize: authorizeManager,
    paginated: true,
    handler: async (ctx) => {
      const only = visibleTo(ctx.access, 4);
      const rows = await db.rows<WebhookListRow>(
        `SELECT ${WEBHOOK_COLUMNS} FROM webhooks
          WHERE org_id = $1 AND deleted_at IS NULL AND seq > $2${only.sql}
          ORDER BY seq LIMIT $3`,
        [ctx.org.id, ctx.page.after, ctx.page.limit + 1, ...only.values],
      );
      return ok(ctx.paginate(rows, serializeWebhook));
    },
  });

  // DELETE /api/orgs/{orgId}/webhooks/{webhookId}
  orgRoute(app, {
    method: 'DELETE',
    path: '/api/orgs/:orgId/webhooks/:webhookId',
    roles: ANY_MEMBER,
    authorize: authorizeManager,
    load: async (ctx) => ({ webhook: await loadWebhook(ctx) }),
    handler: async (ctx) => {
      // A mark, not a row delete: an action enqueueing an event at this moment
      // must not fail its foreign key check. Only this webhook's own rows are
      // touched. Its pending deliveries go now (D42); one inserted by a
      // transaction still in flight is dropped by the worker.
      await withTransaction(async (tx) => {
        // Fresh access, locked until the write commits: an owner deletes any
        // webhook of the org, a lead only their own `lead` webhook.
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        if (!mayManageWebhooks(access)) throw forbidden();
        const only = visibleTo(access, 3);
        const result = await tx.query(
          `UPDATE webhooks SET deleted_at = now(), secret = ''
            WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL${only.sql}`,
          [ctx.res.webhook.id, ctx.org.id, ...only.values],
        );
        if ((result.rowCount ?? 0) === 0) throw notFound();
        await tx.query('DELETE FROM webhook_deliveries WHERE webhook_id = $1', [ctx.res.webhook.id]);
      });
      return noContent();
    },
  });

  // GET /api/orgs/{orgId}/webhooks/{webhookId}/deliveries
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/webhooks/:webhookId/deliveries',
    roles: ANY_MEMBER,
    authorize: authorizeManager,
    load: async (ctx) => ({ webhook: await loadWebhook(ctx) }),
    paginated: true,
    handler: async (ctx) => {
      // Finished attempts, in the order they finished (listed_seq, W13). An
      // attempt still in flight is not listed yet and will be listed after
      // every attempt visible now, so a cursor never skips it.
      const rows = await db.rows<DeliveryAttemptRow>(
        `SELECT id, listed_seq AS seq, delivery_id, webhook_id, event_id, event_type, attempt, status_code, error,
                finished_at AS created_at
           FROM webhook_delivery_attempts
          WHERE webhook_id = $1 AND listed_seq IS NOT NULL AND listed_seq > $2
          ORDER BY listed_seq
          LIMIT $3`,
        [ctx.res.webhook.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, serializeDeliveryAttempt));
    },
  });

  startDeliveryWorker(app.log);
}
