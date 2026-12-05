import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, rateLimited, unauthenticated } from '../../http/errors';
import { created, noContent, ok, publicRoute, userRoute } from '../../http/route';
import { v } from '../../http/validate';
import { registerLoop } from '../../shared/loops';
import type { UserRow } from '../../shared/rows';
import { serializeUser } from '../../shared/serializers';
import { deleteOldAttempts, isLimited, recordFailure } from './login-limit';
import { HashQueueFullError, hashPassword, preparePasswordHashing, verifyPassword } from './passwords';
import { createSession, deleteSession } from './sessions';

// The same answer for a wrong password and an unknown email.
const LOGIN_FAILED = 'The email or password is wrong';

/**
 * When the line of waiting password hashes is full the server is overloaded:
 * answer 429 `rate_limited` with Retry-After instead of queueing without end.
 * This is not a rate limit on a caller (D9 still holds).
 */
async function hashing<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof HashQueueFullError) {
      throw rateLimited(err.retryAfterSeconds, 'The server is busy, try again shortly');
    }
    throw err;
  }
}

/** Run before the server listens: see `preparePasswordHashing`. */
export const prepare = preparePasswordHashing;

/** The auth module: register, login, logout and GET /api/me. */
export function register(app: FastifyInstance): void {
  // POST /api/auth/register
  publicRoute(app, {
    method: 'POST',
    path: '/api/auth/register',
    body: v.object({
      email: v.email(),
      password: v.string({ min: 10, max: 1024 }),
      name: v.string({ min: 1, max: 200 }),
    }),
    handler: async (ctx) => {
      // Hash before looking at the email, so the response time does not
      // depend on whether the address is already registered.
      const passwordHash = await hashing(hashPassword(ctx.body.password));
      const result = await withTransaction(async (tx) => {
        const user = await tx.maybeOne<UserRow>(
          `INSERT INTO users (email, name, password_hash)
           VALUES ($1, $2, $3)
           ON CONFLICT (email) DO NOTHING
           RETURNING *`,
          [ctx.body.email, ctx.body.name, passwordHash],
        );
        if (!user) throw conflict('email_taken', 'An account with this email already exists');
        return { user, token: await createSession(tx, user.id) };
      });
      return created({ user: serializeUser(result.user), token: result.token });
    },
  });

  // POST /api/auth/login
  publicRoute(app, {
    method: 'POST',
    path: '/api/auth/login',
    body: v.object({
      // Not checked as an address: a login with a malformed email is just a failed login.
      email: v.string({ min: 1, max: 254 }),
      password: v.string({ max: 1024 }),
    }),
    handler: async (ctx) => {
      const email = ctx.body.email.toLowerCase();
      const blockedFor = await isLimited(email);
      if (blockedFor !== null) throw rateLimited(blockedFor);

      const user = await db.maybeOne<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
      const matches = await hashing(verifyPassword(ctx.body.password, user ? user.password_hash : null));
      if (!user || !matches) {
        const wait = await recordFailure(email);
        if (wait !== null) throw rateLimited(wait);
        throw unauthenticated(LOGIN_FAILED);
      }
      // The limit may have come on while the password was being checked.
      const blockedNow = await isLimited(email);
      if (blockedNow !== null) throw rateLimited(blockedNow);

      const token = await createSession(db, user.id);
      return ok({ user: serializeUser(user), token });
    },
  });

  // POST /api/auth/logout
  userRoute(app, {
    method: 'POST',
    path: '/api/auth/logout',
    handler: async (ctx) => {
      await deleteSession(db, ctx.user.sessionId);
      return noContent();
    },
  });

  // GET /api/me
  userRoute(app, {
    method: 'GET',
    path: '/api/me',
    handler: async (ctx) => ok({ user: serializeUser(ctx.user) }),
  });

  registerLoop({
    name: 'auth-cleanup',
    intervalMs: 60_000,
    run: async () => {
      await deleteOldAttempts();
      await db.query('DELETE FROM sessions WHERE expires_at < now()');
    },
  });
}
