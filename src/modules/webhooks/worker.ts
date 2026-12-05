import { Client } from 'pg';
import { getConfig } from '../../config';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import type { Tx } from '../../db/pool';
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
//   - claims due rows with FOR UPDATE SKIP LOCKED in one short statement, so
//     two instances never take the same attempt and no transaction or row lock
//     is open during the HTTP call. The claim itself counts the attempt
//     (attempts + 1), writes its history row, sets a lease token and moves
//     next_attempt_at to "lease end + backoff": an attempt whose outcome is
//     never recorded (a crash, a restart) still counts as made, so no
//     delivery gets more than five HTTP attempts;
//   - claims round-robin across webhooks, with a per-webhook cap well under
//     the global one, so one slow or backed-up receiver cannot take every
//     slot or keep another webhook waiting;
//   - records the outcome under its lease token only, so a worker whose
//     lease lapsed cannot change a row another worker has claimed since.

export const MAX_ATTEMPTS = 5;
const MAX_IN_FLIGHT = 32;
const MAX_IN_FLIGHT_PER_WEBHOOK = 4;
const POLL_MS = 1000;
/** Lease of one claim: longer than one attempt (5 s) plus recording it. */
export const CLAIM_SECONDS = 20;

interface ClaimedDelivery {
  id: string;
  event_id: string;
  webhook_id: string;
  /** The number of this attempt, already counted. */
  attempts: number;
  lease: string;
  attempt_id: string;
  url: string;
  secret: string;
  deleted: boolean;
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
let passes = 0;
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
  passes += 1;
  if (passes % 10 === 1) {
    await closeLostLastAttempts();
    await finishLostAttempts();
  }
  const free = MAX_IN_FLIGHT - inFlightTotal;
  if (free <= 0) return;
  const busyIds = [...inFlight.keys()];
  const busyCounts = busyIds.map((id) => inFlight.get(id) ?? 0);
  const claimed = await claim(free, busyIds, busyCounts);
  for (const delivery of claimed) {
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

/** A fifth attempt whose lease lapsed without an outcome: the delivery has used its attempts. */
async function closeLostLastAttempts(): Promise<void> {
  await db.query(
    `UPDATE webhook_deliveries
        SET status = 'failed', completed_at = now(), locked_until = NULL, lease = NULL
      WHERE status = 'pending' AND attempts >= $1 AND locked_until <= now()`,
    [MAX_ATTEMPTS],
  );
}

/**
 * Records an attempt's outcome and its place in the deliveries list. The lock
 * on the webhook row makes these commits happen in listed_seq order for one
 * webhook, so a reader always sees a prefix of the list (W13).
 */
async function finishAttemptRow(tx: Tx, webhookId: string, attemptId: string, statusCode: number | null, reason: string): Promise<void> {
  await tx.query('SELECT 1 FROM webhooks WHERE id = $1 FOR NO KEY UPDATE', [webhookId]);
  await tx.query(
    `UPDATE webhook_delivery_attempts
        SET status_code = $2, error = $3, finished_at = now(), listed_seq = nextval('webhook_attempt_listing_seq')
      WHERE id = $1 AND listed_seq IS NULL`,
    [attemptId, statusCode, reason],
  );
}

/** Attempts whose worker died mid-attempt: list them as no response once their lease has lapsed. */
async function finishLostAttempts(): Promise<void> {
  const lost = await db.rows<{ id: string; webhook_id: string }>(
    `SELECT id, webhook_id FROM webhook_delivery_attempts
      WHERE error = 'sending' AND created_at < now() - make_interval(secs => $1)
      LIMIT 100`,
    [CLAIM_SECONDS + 5],
  );
  for (const row of lost) {
    await withTransaction((tx) => finishAttemptRow(tx, row.webhook_id, row.id, null, 'lost'));
  }
}

async function claim(limit: number, busyIds: string[], busyCounts: number[]): Promise<ClaimedDelivery[]> {
  // One statement. `ranked` numbers each webhook's due rows; a webhook may
  // take only the slots its cap leaves after what this process already has in
  // flight, and ordering by that number takes one row from every webhook
  // before a second from any. The claim counts the attempt, writes its
  // history row (seq is therefore the start order) and sets the lease.
  return db.rows<ClaimedDelivery>(
    `WITH ranked AS (
       SELECT d.id, d.webhook_id, d.next_attempt_at, d.seq,
              row_number() OVER (PARTITION BY d.webhook_id ORDER BY d.next_attempt_at, d.seq) AS rn
         FROM webhook_deliveries d
        WHERE d.status = 'pending'
          AND d.attempts < $6
          AND d.next_attempt_at <= now()
          AND (d.locked_until IS NULL OR d.locked_until <= now())
     ), allowed AS (
       SELECT r.id
         FROM ranked r
         LEFT JOIN unnest($2::uuid[], $3::int[]) AS busy (webhook_id, n) ON busy.webhook_id = r.webhook_id
        WHERE r.rn <= $4 - COALESCE(busy.n, 0)
        ORDER BY r.rn, r.next_attempt_at, r.seq
        LIMIT $1
     ), due AS (
       SELECT d.id
         FROM webhook_deliveries d
         JOIN allowed a ON a.id = d.id
        WHERE d.status = 'pending'
          AND d.attempts < $6
          AND d.next_attempt_at <= now()
          AND (d.locked_until IS NULL OR d.locked_until <= now())
        FOR UPDATE OF d SKIP LOCKED
     ), claimed AS (
       UPDATE webhook_deliveries d
          SET attempts = d.attempts + 1,
              lease = gen_random_uuid(),
              locked_until = now() + make_interval(secs => $5),
              -- If this attempt's outcome is never recorded, the next one is
              -- due when the lease has lapsed plus the normal backoff.
              next_attempt_at = now() + make_interval(secs => $5 + $7 * power(2, d.attempts))
         FROM due
        WHERE d.id = due.id
       RETURNING d.id, d.event_id, d.webhook_id, d.attempts, d.lease
     ), logged AS (
       INSERT INTO webhook_delivery_attempts (delivery_id, webhook_id, event_id, event_type, attempt, status_code, error)
       SELECT c.id, c.webhook_id, c.event_id, e.type, c.attempts, NULL, 'sending'
         FROM claimed c
         JOIN webhook_events e ON e.id = c.event_id
       RETURNING id, delivery_id
     )
     SELECT c.id, c.event_id, c.webhook_id, c.attempts, c.lease, l.id AS attempt_id,
            w.url, w.secret, (w.deleted_at IS NOT NULL) AS deleted,
            e.type AS event_type, e.payload, e.created_at AS event_created_at,
            (w.org_id = e.org_id) AS same_org
       FROM claimed c
       JOIN logged l ON l.delivery_id = c.id
       JOIN webhooks w ON w.id = c.webhook_id
       JOIN webhook_events e ON e.id = c.event_id`,
    [limit, busyIds, busyCounts, MAX_IN_FLIGHT_PER_WEBHOOK, CLAIM_SECONDS, MAX_ATTEMPTS, getConfig().webhookRetryBaseSeconds],
  );
}

function bodyOf(delivery: ClaimedDelivery): Buffer {
  return Buffer.from(
    JSON.stringify({
      id: delivery.event_id,
      type: delivery.event_type,
      created_at: toIsoRequired(delivery.event_created_at),
      data: delivery.payload,
    }),
    'utf8',
  );
}

async function attempt(delivery: ClaimedDelivery): Promise<void> {
  const number = delivery.attempts;

  if (delivery.deleted) {
    // Queued by a transaction that committed after the webhook was deleted (D42).
    await db.query('DELETE FROM webhook_deliveries WHERE id = $1 AND lease = $2', [delivery.id, delivery.lease]);
    return;
  }

  let outcome: AttemptOutcome;
  let secret = '';
  try {
    secret = openSecret(delivery.webhook_id, delivery.secret);
  } catch {
    secret = '';
  }
  if (!delivery.same_org) {
    // Never send one org's event to another org's webhook.
    outcome = { kind: 'blocked' };
  } else if (secret === '') {
    // A secret that does not decrypt (a changed application key) cannot sign anything.
    outcome = { kind: 'network' };
  } else {
    try {
      outcome = await sendAttempt(delivery.url, secret, bodyOf(delivery));
    } catch {
      outcome = { kind: 'network' };
    }
  }

  const delivered = isSuccess(outcome);
  const finished = delivered || number >= MAX_ATTEMPTS || !delivery.same_org;
  const delayMs = finished ? 0 : retryDelayMs(number);
  const statusCode = outcome.kind === 'response' ? outcome.statusCode : null;

  await withTransaction(async (tx) => {
    // The history row is this attempt's own: record what happened and give it
    // its place in the list.
    await finishAttemptRow(tx, delivery.webhook_id, delivery.attempt_id, statusCode, outcome.kind);
    // The delivery row only while this worker still holds its lease.
    await tx.query(
      `UPDATE webhook_deliveries
          SET status = $3,
              next_attempt_at = now() + make_interval(secs => $4),
              locked_until = NULL,
              lease = NULL,
              completed_at = CASE WHEN $3 = 'pending' THEN NULL ELSE now() END
        WHERE id = $1 AND lease = $2 AND status = 'pending'`,
      [delivery.id, delivery.lease, delivered ? 'delivered' : finished ? 'failed' : 'pending', delayMs / 1000],
    );
  });

  if (!finished) wakeAt(delayMs);
}
