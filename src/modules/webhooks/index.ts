import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { notFound, validationError } from '../../http/errors';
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
    `SELECT ${WEBHOOK_COLUMNS} FROM webhooks WHERE id = $1 AND org_id = $2`,
    [webhookId, orgId],
  );
  if (!row) throw notFound();
  return row;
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
      const row = await db.one<WebhookListRow>(
        `INSERT INTO webhooks (id, org_id, url, events, secret)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${WEBHOOK_COLUMNS}`,
        [id, ctx.org.id, ctx.body.url, ctx.body.events, sealSecret(id, secret)],
      );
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
        `SELECT ${WEBHOOK_COLUMNS} FROM webhooks WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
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
      // Deliveries and attempts go with it (ON DELETE CASCADE), so nothing pending is sent (D42).
      const result = await db.query('DELETE FROM webhooks WHERE id = $1 AND org_id = $2', [ctx.res.webhook.id, ctx.org.id]);
      if ((result.rowCount ?? 0) === 0) throw notFound();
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
      const rows = await db.rows<DeliveryAttemptRow>(
        `SELECT id, seq, delivery_id, webhook_id, event_id, event_type, attempt, status_code, error, created_at
           FROM webhook_delivery_attempts
          WHERE webhook_id = $1 AND seq > $2
          ORDER BY seq
          LIMIT $3`,
        [ctx.res.webhook.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, serializeDeliveryAttempt));
    },
  });

  startDeliveryWorker(app.log);
}
