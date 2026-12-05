import { createHash } from 'node:crypto';
import type { Tx } from '../../db/pool';
import { db } from '../../db/pool';

// Idempotency keys (D26). A key belongs to one user and one operation
// ('order', 'refund'). The key row is inserted inside the transaction that
// does the work, under the table's primary key:
//
//   - a request that fails rolls back, so it leaves no key behind;
//   - a second request with the same key waits on the primary key until the
//     first one commits or rolls back, so identical requests arriving at the
//     same instant do the work once and the others get the stored response.
//
// Use it like this, as the first statements of the transaction:
//
//   const claim = await claimIdempotencyKey(tx, { userId, operation, key, fingerprint });
//   if (claim.kind === 'replay') return replay(claim.status, claim.body);
//   ... input checks that answer 400 ...
//   if (claim.kind === 'conflict') throw conflict('idempotency_conflict', ...);
//   ... the work ...
//   await storeIdempotentResponse(tx, { userId, operation, key }, status, body, resourceId);

export type IdempotentOperation = 'order' | 'refund';

/** Keys are remembered this long (D26: 48 hours; the spec asks for at least 24). */
export const IDEMPOTENCY_KEY_TTL_HOURS = 48;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const inner = (value as Record<string, unknown>)[key];
      if (inner !== undefined) sorted[key] = canonical(inner);
    }
    return sorted;
  }
  return value;
}

/**
 * The fingerprint of a request: a SHA-256 over the route and the whole
 * normalised body. Two requests are "the same" exactly when their
 * fingerprints are equal.
 *
 *   route           the method and the exact path with its ids, for example
 *                   `POST /api/events/<id>/orders`, so the same key sent to
 *                   another event or order is a different request
 *   normalisedBody  the whole validated body after the caller has removed
 *                   differences that do not count (order lines merged by
 *                   ticket type and sorted; refund ticket ids sorted).
 *                   Object keys are sorted here, so key order never matters.
 */
export function requestFingerprint(route: string, normalisedBody: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify({ route, body: canonical(normalisedBody) }), 'utf8')
    .digest('hex');
}

export interface IdempotencyScope {
  userId: string;
  operation: IdempotentOperation;
  key: string;
}

export type IdempotencyClaim =
  /** The key is new. Do the work, then call `storeIdempotentResponse`. */
  | { kind: 'new' }
  /** The same request already succeeded. Answer with the stored response. */
  | { kind: 'replay'; status: number; body: unknown }
  /** The key was used by a different request: 409 `idempotency_conflict`, after the 400 checks. */
  | { kind: 'conflict' };

interface KeyRow {
  fingerprint: string;
  response_status: number | null;
  response_body: unknown;
}

/**
 * Claims the key for this transaction, or reports what an earlier request
 * with the same key did. When another transaction is using the key right
 * now, this waits for it to finish.
 */
export async function claimIdempotencyKey(
  tx: Tx,
  scope: IdempotencyScope & { fingerprint: string },
): Promise<IdempotencyClaim> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const inserted = await tx.query(
      `INSERT INTO idempotency_keys (user_id, operation, key, fingerprint)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, operation, key) DO NOTHING`,
      [scope.userId, scope.operation, scope.key, scope.fingerprint],
    );
    if (inserted.rowCount === 1) return { kind: 'new' };
    const existing = await tx.maybeOne<KeyRow>(
      `SELECT fingerprint, response_status, response_body
         FROM idempotency_keys
        WHERE user_id = $1 AND operation = $2 AND key = $3`,
      [scope.userId, scope.operation, scope.key],
    );
    // The row can vanish between the two statements only when the purge
    // removed it at that moment; then the key is free again.
    if (!existing) continue;
    if (existing.fingerprint !== scope.fingerprint) return { kind: 'conflict' };
    if (existing.response_status === null) {
      throw new Error('An idempotency key was committed without its response');
    }
    return { kind: 'replay', status: existing.response_status, body: existing.response_body };
  }
  throw new Error('Could not claim an idempotency key');
}

/**
 * Stores the response of the request that claimed the key, in the same
 * transaction. The body is kept as the JSON text it is sent as (a `json`
 * column, not `jsonb`), so a replay has the same bytes, key order included.
 */
export async function storeIdempotentResponse(
  tx: Tx,
  scope: IdempotencyScope,
  status: number,
  body: unknown,
  resourceId: string,
): Promise<void> {
  const result = await tx.query(
    `UPDATE idempotency_keys
        SET response_status = $4, response_body = $5::json, resource_id = $6
      WHERE user_id = $1 AND operation = $2 AND key = $3`,
    [scope.userId, scope.operation, scope.key, status, JSON.stringify(body), resourceId],
  );
  if (result.rowCount !== 1) throw new Error('The idempotency key was not claimed in this transaction');
}

/** Forgets keys older than the retention time. Run by a background loop. */
export async function purgeOldIdempotencyKeys(): Promise<void> {
  await db.query(`DELETE FROM idempotency_keys WHERE created_at < now() - make_interval(hours => $1)`, [
    IDEMPOTENCY_KEY_TTL_HOURS,
  ]);
}
