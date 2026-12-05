import type { FastifyRequest } from 'fastify';
import { db } from '../db/pool';
import { hashSessionToken } from '../shared/ids';
import type { OrgRow, Role } from '../shared/rows';
import { notFound, unauthenticated } from './errors';

/** The caller, from a valid bearer token. Never holds the token or the password hash. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  created_at: Date;
  /** The session row behind the token; logout deletes it. */
  sessionId: string;
}

/** Sessions last 24 hours from login. */
export const SESSION_TTL_SECONDS = 24 * 60 * 60;

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9_-]{20,200})$/i;

interface SessionUserRow {
  id: string;
  email: string;
  name: string;
  created_at: Date;
  session_id: string;
}

/**
 * Resolves `Authorization: Bearer <token>` to a user through the sessions
 * table. A missing header, a malformed one, an unknown token, a logged-out
 * token and an expired token all answer 401 `unauthenticated`.
 */
export async function authenticate(req: FastifyRequest): Promise<AuthUser> {
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? BEARER_PATTERN.exec(header) : null;
  if (!match?.[1]) throw unauthenticated();
  const row = await db.maybeOne<SessionUserRow>(
    `SELECT u.id, u.email, u.name, u.created_at, s.id AS session_id
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashSessionToken(match[1])],
  );
  if (!row) throw unauthenticated();
  return { id: row.id, email: row.email, name: row.name, created_at: row.created_at, sessionId: row.session_id };
}

export interface OrgMembership {
  org: OrgRow;
  role: Role;
}

/**
 * Loads an org and the caller's role in it. An org that does not exist and
 * an org the caller is not a member of look the same: 404 `not_found`.
 */
export async function loadMembership(orgId: string, userId: string): Promise<OrgMembership> {
  const membership = await findMembership(orgId, userId);
  if (!membership) throw notFound();
  return membership;
}

/** Like `loadMembership`, but returns null for a non-member instead of throwing. */
export async function findMembership(orgId: string, userId: string): Promise<OrgMembership | null> {
  const row = await db.maybeOne<OrgRow & { role: Role }>(
    `SELECT o.id, o.seq, o.name, o.slug, o.created_at, m.role
       FROM orgs o
       JOIN memberships m ON m.org_id = o.id
      WHERE o.id = $1 AND m.user_id = $2`,
    [orgId, userId],
  );
  if (!row) return null;
  const { role, ...org } = row;
  return { org, role };
}
