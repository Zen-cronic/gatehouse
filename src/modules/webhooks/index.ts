import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { forbidden, notFound, validationError } from '../../http/errors';
import { created, noContent, ok, orgRoute, OWNER_ONLY } from '../../http/route';
import { v } from '../../http/validate';
import { newId, newWebhookSecret } from '../../shared/ids';
import { WEBHOOK_EVENT_TYPES } from '../../shared/rows';
import type { DeliveryAttemptRow, WebhookEventType, WebhookRow } from '../../shared/rows';
import { serializeDeliveryAttempt, serializeWebhook } from '../../shared/serializers';
import { checkUrlForRegistration, MAX_URL_LENGTH, UrlRejected } from './address-rules';
import { sealSecret } from './secret-box';
import { startDeliveryWorker } from './worker';

// The webhooks module: registration routes (owners only) and the delivery
// worker. Address rules are in address-rules.ts, the pinned and signed HTTP
// attempt in sender.ts, the claim and retry loop in worker.ts.

type WebhookListRow = Pick<WebhookRow, 'id' | 'seq' | 'org_id' | 'url' | 'events' | 'created_at'>;

const WEBHOOK_COLUMNS = 'id, seq, org_id, url, events, created_at';

async function loadWebhook(orgId: string, webhookId: string): Promise<WebhookListRow> {
  const row = await db.maybeOne<WebhookListRow>(
    `SELECT ${WEBHOOK_COLUMNS} FROM webhooks WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
    [webhookId, orgId],
  );
  if (!row) throw notFound();
  return row;
}

/**
 * Inside the transaction that writes: the caller is still an owner. FOR SHARE
 * waits for a removal or demotion in flight (those lock the membership row
 * FOR UPDATE), so the two are ordered. Removed: 404; demoted: 403.
 */
async function requireOwner(tx: Tx, orgId: string, userId: string): Promise<void> {
  const member = await tx.maybeOne<{ role: string }>(
    'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 FOR SHARE',
    [orgId, userId],
  );
  if (!member) throw notFound();
  if (member.role !== 'owner') throw forbidden();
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
    roles: OWNER_ONLY,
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
        // The URL check above can take seconds (DNS). The caller must still be
        // an owner when the webhook is written.
        await requireOwner(tx, ctx.org.id, ctx.user.id);
        return tx.one<WebhookListRow>(
          `INSERT INTO webhooks (id, org_id, url, events, secret)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING ${WEBHOOK_COLUMNS}`,
          [id, ctx.org.id, ctx.body.url, ctx.body.events, sealSecret(id, secret)],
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
    roles: OWNER_ONLY,
    paginated: true,
    handler: async (ctx) => {
      const rows = await db.rows<WebhookListRow>(
        `SELECT ${WEBHOOK_COLUMNS} FROM webhooks
          WHERE org_id = $1 AND deleted_at IS NULL AND seq > $2
          ORDER BY seq LIMIT $3`,
        [ctx.org.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, serializeWebhook));
    },
  });

  // DELETE /api/orgs/{orgId}/webhooks/{webhookId}
  orgRoute(app, {
    method: 'DELETE',
    path: '/api/orgs/:orgId/webhooks/:webhookId',
    roles: OWNER_ONLY,
    load: async (ctx) => ({ webhook: await loadWebhook(ctx.org.id, ctx.params.webhookId as string) }),
    handler: async (ctx) => {
      // A mark, not a row delete: an action enqueueing an event at this moment
      // must not fail its foreign key check. Only this webhook's own rows are
      // touched. Its pending deliveries go now (D42); one inserted by a
      // transaction still in flight is dropped by the worker.
      await withTransaction(async (tx) => {
        await requireOwner(tx, ctx.org.id, ctx.user.id);
        const result = await tx.query(
          `UPDATE webhooks SET deleted_at = now(), secret = '' WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
          [ctx.res.webhook.id, ctx.org.id],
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
    roles: OWNER_ONLY,
    load: async (ctx) => ({ webhook: await loadWebhook(ctx.org.id, ctx.params.webhookId as string) }),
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
