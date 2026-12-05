import { Client } from 'pg';
import { getConfig } from '../../config';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { registerLoop } from '../../shared/loops';
import type { LoopHandle } from '../../shared/loops';
import { describeError } from '../../shared/safe-error';
import { toIsoRequired } from '../../shared/time';
import { WEBHOOK_NOTIFY_CHANNEL } from '../../shared/webhook-events';
import type { WebhookEventType } from '../../shared/rows';
import { openSecret } from './secret-box';
import { isSuccess, sendAttempt } from './sender';
import type { AttemptOutcome } from './sender';

// The delivery worker. The foundation's outbox writes one webhook_deliveries
// row per event and subscribed webhook, in the transaction of the action, and
// sends a pg_notify at commit. This worker:
//
//   - wakes on that notification, on a timer set for the next retry, and on a
//     short poll (so a missed notification or a restart loses nothing);
//   - claims due rows with FOR UPDATE SKIP LOCKED in one short statement that
//     sets `locked_until`, so two instances never take the same attempt, and
//     no transaction or row lock is open during the HTTP call;
//   - sends with bounded concurrency, overall and per webhook, so one slow
//     receiver cannot take every slot;
//   - records the attempt and the delivery's next state in one transaction,
//     guarded by the attempt number, so an attempt is recorded once even if a
//     lapsed claim was taken over.
//
// A process that dies mid-attempt leaves the claim to lapse; the row is then
// due again and the same attempt number is sent once more.

export const MAX_ATTEMPTS = 5;
const MAX_IN_FLIGHT = 32;
const MAX_IN_FLIGHT_PER_WEBHOOK = 4;
const POLL_MS = 1000;
/** Longer than one attempt (5 s) plus recording it. */
const CLAIM_SECONDS = 20;

interface ClaimedDelivery {
  id: string;
  event_id: string;
  webhook_id: string;
  attempts: number;
  url: string;
  secret: string;
  event_type: WebhookEventType;
  payload: Record<string, unknown>;
  event_created_at: Date;
  same_org: boolean;
}

interface Log {
  error(details: object, message: string): void;
}

const inFlight = new Map<string, number>(); // webhook id to attempts in flight
let inFlightTotal = 0;
let loop: LoopHandle | undefined;
let listener: Client | undefined;
let listenerStarting = false;
let retryTimer: NodeJS.Timeout | undefined;
let retryAt = Infinity;
let log: Log = { error: () => undefined };

/** The wait after failed attempt n: WEBHOOK_RETRY_BASE_SECONDS x 2^(n-1). */
export function retryDelayMs(attempt: number): number {
  return Math.round(getConfig().webhookRetryBaseSeconds * 1000 * 2 ** (attempt - 1));
}

export function startDeliveryWorker(logger?: Log): void {
  if (logger) log = logger;
  loop = registerLoop({ name: 'webhook-delivery', intervalMs: POLL_MS, run: runOnce });
}

function wake(): void {
  loop?.wake();
}

/** Wakes the loop when the earliest scheduled retry is due. */
function wakeAt(delayMs: number): void {
  const at = Date.now() + delayMs;
  if (at >= retryAt && retryTimer) return;
  if (retryTimer) clearTimeout(retryTimer);
  retryAt = at;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    retryAt = Infinity;
    wake();
  }, Math.max(0, delayMs));
  retryTimer.unref();
}

async function ensureListener(): Promise<void> {
  if (listener || listenerStarting) return;
  listenerStarting = true;
  const { db: cfg } = getConfig();
  const client = new Client({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    database: cfg.database,
    password: cfg.password,
    application_name: 'gatehouse-webhook-listener',
  });
  const drop = (): void => {
    if (listener === client) listener = undefined;
    client.removeAllListeners('notification');
    void client.end().catch(() => undefined);
  };
  client.on('error', drop);
  client.on('end', drop);
  client.on('notification', () => wake());
  try {
    await client.connect();
    await client.query(`LISTEN ${WEBHOOK_NOTIFY_CHANNEL}`);
    listener = client;
  } catch (err) {
    log.error({ error: describeError(err) }, 'webhook listener could not connect');
    drop();
  } finally {
    listenerStarting = false;
  }
}

async function runOnce(): Promise<void> {
  void ensureListener();
  const free = MAX_IN_FLIGHT - inFlightTotal;
  if (free <= 0) return;
  const saturated = [...inFlight.entries()].filter(([, n]) => n >= MAX_IN_FLIGHT_PER_WEBHOOK).map(([id]) => id);
  const claimed = await claim(free, saturated);
  // One claim can return more rows for a webhook than its cap allows; hand the extra ones back.
  const taken = new Map<string, number>();
  const extra: string[] = [];
  const toSend = claimed.filter((delivery) => {
    const count = (inFlight.get(delivery.webhook_id) ?? 0) + (taken.get(delivery.webhook_id) ?? 0);
    if (count >= MAX_IN_FLIGHT_PER_WEBHOOK) {
      extra.push(delivery.id);
      return false;
    }
    taken.set(delivery.webhook_id, (taken.get(delivery.webhook_id) ?? 0) + 1);
    return true;
  });
  if (extra.length > 0) {
    await db.query('UPDATE webhook_deliveries SET locked_until = NULL WHERE id = ANY ($1::uuid[]) AND status = $2', [extra, 'pending']);
  }
  for (const delivery of toSend) {
    inFlight.set(delivery.webhook_id, (inFlight.get(delivery.webhook_id) ?? 0) + 1);
    inFlightTotal += 1;
    void attempt(delivery)
      .catch((err: unknown) => log.error({ error: describeError(err) }, 'webhook attempt failed to record'))
      .finally(() => {
        const left = (inFlight.get(delivery.webhook_id) ?? 1) - 1;
        if (left <= 0) inFlight.delete(delivery.webhook_id);
        else inFlight.set(delivery.webhook_id, left);
        inFlightTotal -= 1;
        wake();
      });
  }
}

async function claim(limit: number, skipWebhooks: string[]): Promise<ClaimedDelivery[]> {
  // One statement: the row locks last only for its duration, and the claim
  // itself is the `locked_until` value it writes.
  return db.rows<ClaimedDelivery>(
    `WITH due AS (
       SELECT d.id
         FROM webhook_deliveries d
        WHERE d.status = 'pending'
          AND d.next_attempt_at <= now()
          AND (d.locked_until IS NULL OR d.locked_until <= now())
          AND NOT (d.webhook_id = ANY ($2::uuid[]))
        ORDER BY d.next_attempt_at, d.seq
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     ), claimed AS (
       UPDATE webhook_deliveries d
          SET locked_until = now() + make_interval(secs => $3)
         FROM due
        WHERE d.id = due.id
       RETURNING d.id, d.event_id, d.webhook_id, d.attempts
     )
     SELECT c.id, c.event_id, c.webhook_id, c.attempts,
            w.url, w.secret,
            e.type AS event_type, e.payload, e.created_at AS event_created_at,
            (w.org_id = e.org_id) AS same_org
       FROM claimed c
       JOIN webhooks w ON w.id = c.webhook_id
       JOIN webhook_events e ON e.id = c.event_id`,
    [limit, skipWebhooks, CLAIM_SECONDS],
  );
}

async function attempt(delivery: ClaimedDelivery): Promise<void> {
  const number = delivery.attempts + 1;
  const startedAt = new Date();

  let outcome: AttemptOutcome;
  if (!delivery.same_org || number > MAX_ATTEMPTS) {
    // Never send one org's event to another org's webhook.
    outcome = { kind: 'blocked' };
  } else {
    let secret: string;
    try {
      secret = openSecret(delivery.webhook_id, delivery.secret);
    } catch {
      secret = '';
    }
    const body = Buffer.from(
      JSON.stringify({
        id: delivery.event_id,
        type: delivery.event_type,
        created_at: toIsoRequired(delivery.event_created_at),
        data: delivery.payload,
      }),
      'utf8',
    );
    if (secret === '') {
      // A secret that does not decrypt (a changed application key) cannot sign anything.
      outcome = { kind: 'network' };
    } else {
      try {
        outcome = await sendAttempt(delivery.url, secret, body);
      } catch {
        outcome = { kind: 'network' };
      }
    }
  }

  const delivered = isSuccess(outcome);
  const finished = delivered || number >= MAX_ATTEMPTS || !delivery.same_org;
  const delayMs = finished ? 0 : retryDelayMs(number);
  const statusCode = outcome.kind === 'response' ? outcome.statusCode : null;

  await withTransaction(async (tx) => {
    // The attempt number guards against a second worker that took over a lapsed claim.
    const updated = await tx.query(
      `UPDATE webhook_deliveries
          SET attempts = $2,
              status = $3,
              next_attempt_at = now() + make_interval(secs => $4),
              locked_until = NULL,
              completed_at = CASE WHEN $3 = 'pending' THEN NULL ELSE now() END
        WHERE id = $1 AND attempts = $5 AND status = 'pending'`,
      [delivery.id, number, delivered ? 'delivered' : finished ? 'failed' : 'pending', delayMs / 1000, delivery.attempts],
    );
    if ((updated.rowCount ?? 0) === 0) return; // recorded already, or the webhook was deleted
    await tx.query(
      `INSERT INTO webhook_delivery_attempts (delivery_id, webhook_id, event_id, event_type, attempt, status_code, error, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (delivery_id, attempt) DO NOTHING`,
      [delivery.id, delivery.webhook_id, delivery.event_id, delivery.event_type, number, statusCode, outcome.kind, startedAt],
    );
  });

  if (!finished) wakeAt(delayMs);
}
