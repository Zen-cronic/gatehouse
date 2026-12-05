import { db } from '../../db/pool';
import type { Queryable } from '../../db/pool';
import { withTransaction } from '../../db/tx';

// The per-email login limit (D12). Failed logins are rows in login_attempts,
// keyed by the lower-cased email whether or not an account exists. While
// more than 10 of them are younger than 60 seconds, every login for that
// email is a 429, right password included. A 429 is not recorded, and a
// success removes nothing.

const MAX_FAILURES = 10;
const WINDOW_SECONDS = 60;

/**
 * Seconds until the email may try again, or null when it is not limited.
 * The limit ends when the eleventh most recent failure leaves the window.
 */
export async function retryAfterSeconds(q: Queryable, email: string): Promise<number | null> {
  const row = await q.maybeOne<{ wait_seconds: string | number }>(
    `SELECT EXTRACT(EPOCH FROM (attempted_at + make_interval(secs => $2) - now())) AS wait_seconds
       FROM login_attempts
      WHERE email = $1 AND attempted_at > now() - make_interval(secs => $2)
      ORDER BY attempted_at DESC
     OFFSET $3 LIMIT 1`,
    [email, WINDOW_SECONDS, MAX_FAILURES],
  );
  return row ? Math.max(1, Math.ceil(Number(row.wait_seconds))) : null;
}

export function isLimited(email: string): Promise<number | null> {
  return retryAfterSeconds(db, email);
}

/**
 * Records one failed login and returns the wait for a 429, or null for a 401.
 * Attempts for the same email are taken one at a time (a transaction-scoped
 * advisory lock), so however many arrive at the same instant, the first 10
 * are recorded and answered 401, the 11th is recorded and answered 429, and
 * the others find the limit already on, are not recorded, and get 429 too.
 */
export function recordFailure(email: string): Promise<number | null> {
  return withTransaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`login:${email}`]);
    const wait = await retryAfterSeconds(tx, email);
    if (wait !== null) return wait;
    await tx.query('INSERT INTO login_attempts (email) VALUES ($1)', [email]);
    // The failure that makes it more than 10 is counted and answered 429 itself (D12).
    return retryAfterSeconds(tx, email);
  });
}

/** Drops failures that can no longer count. Run by the auth cleanup loop. */
export async function deleteOldAttempts(): Promise<void> {
  await db.query(`DELETE FROM login_attempts WHERE attempted_at < now() - interval '10 minutes'`);
}
