import type { Queryable } from '../../db/pool';
import { SESSION_TTL_SECONDS } from '../../http/auth';
import { hashSessionToken, newSessionToken } from '../../shared/ids';

/**
 * Starts a session for a user and returns the bearer token. The token is
 * 256 random bits; only its SHA-256 is stored, so it cannot be read back
 * from the database. It stops working after 24 hours or at logout.
 */
export async function createSession(q: Queryable, userId: string): Promise<string> {
  const token = newSessionToken();
  await q.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))`,
    [hashSessionToken(token), userId, SESSION_TTL_SECONDS],
  );
  return token;
}

/** Ends one session. Other sessions of the same user keep working. */
export async function deleteSession(q: Queryable, sessionId: string): Promise<void> {
  await q.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
}
