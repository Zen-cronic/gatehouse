import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, forbidden, notFound } from '../../http/errors';
import { ANY_MEMBER, created, noContent, ok, orgRoute, OWNER_ONLY, userRoute } from '../../http/route';
import { v } from '../../http/validate';
import { queueOnMembers } from '../../shared/access';
import type { OrgRow, Role, UserRow } from '../../shared/rows';
import { serializeMember, serializeOrg, serializeOrgWithRole } from '../../shared/serializers';

type MemberRow = Pick<UserRow, 'id' | 'email' | 'name' | 'created_at'> & { role: Role; seq: number };

const MEMBER_SELECT = `
  SELECT u.id, u.email, u.name, u.created_at, m.role, m.seq
    FROM memberships m
    JOIN users u ON u.id = m.user_id`;

const roleSchema = v.oneOf(['owner', 'staff'] as const);
const addMemberBody = v.object({ email: v.email(), role: roleSchema });

/** The member named by `:userId`, or 404 when that user is not in the org. */
async function loadMember(orgId: string, userId: string): Promise<MemberRow> {
  const member = await db.maybeOne<MemberRow>(`${MEMBER_SELECT} WHERE m.org_id = $1 AND m.user_id = $2`, [orgId, userId]);
  if (!member) throw notFound();
  return member;
}

/**
 * Takes this transaction's turn, alone, in the line for the membership rows
 * it is about to lock: the owners' rows and, for a change to a member, that
 * member's row. Without it the row locks below wait for a gap between the
 * shared locks of those members' own writes, and a member who writes without
 * a pause leaves none (see `queueOnMembers`). The owners are read here
 * without a lock; someone made an owner a moment later is still locked
 * below, only without a place in line.
 */
async function queueOnOwners(tx: Tx, orgId: string, alsoUserId?: string): Promise<void> {
  const owners = await tx.rows<{ user_id: string }>(`SELECT user_id FROM memberships WHERE org_id = $1 AND role = 'owner'`, [orgId]);
  const userIds = owners.map((owner) => owner.user_id);
  if (alsoUserId !== undefined) userIds.push(alsoUserId);
  await queueOnMembers(
    tx,
    orgId,
    userIds.map((userId) => ({ userId, mode: 'exclusive' as const })),
  );
}

/**
 * Locks the org's owner rows and returns the owners' user ids (D43). Every
 * write to an org's memberships takes this lock first, so those writes run
 * one after the other, and each one sees what the one before it did.
 */
async function lockOwners(tx: Tx, orgId: string): Promise<string[]> {
  await queueOnOwners(tx, orgId);
  const owners = await tx.rows<{ user_id: string }>(
    `SELECT user_id FROM memberships WHERE org_id = $1 AND role = 'owner' ORDER BY user_id FOR UPDATE`,
    [orgId],
  );
  return owners.map((owner) => owner.user_id);
}

/**
 * Inside the lock: the caller must still be an owner. The pipeline checked
 * that before the lock, but another owner's request may have removed or
 * demoted the caller since. A removed caller gets 404 and a demoted one 403,
 * as the pipeline would have answered had it run a moment later.
 */
async function requireOwnerInLock(tx: Tx, orgId: string, callerId: string, ownerIds: string[]): Promise<void> {
  if (ownerIds.includes(callerId)) return;
  const membership = await tx.maybeOne<{ role: Role }>(
    'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2',
    [orgId, callerId],
  );
  throw membership ? forbidden() : notFound();
}

/**
 * Takes the lock and the target's row in one pass, in ascending user id, and
 * reports the target's role and how many owners there are besides the
 * target. Ascending user id is the order in which every transaction locks
 * membership rows (see `lockAccessForTeamUser` in src/shared/access.ts), so
 * this one and a change to the same user's teams never wait on each other.
 * The last-owner rule is checked with the result before `requireOwnerInLock`,
 * so two owners who demote or remove each other at once get one success and
 * one 409 `last_owner` (D43).
 */
async function lockForOwnerChange(
  tx: Tx,
  orgId: string,
  userId: string,
): Promise<{ role: Role; otherOwners: number; ownerIds: string[] }> {
  await queueOnOwners(tx, orgId, userId);
  // The rows are read again once locked: an owner demoted while this
  // statement waited is no longer returned, unless they are the target.
  const rows = await tx.rows<{ user_id: string; role: Role }>(
    `SELECT user_id, role
       FROM memberships
      WHERE org_id = $1 AND (role = 'owner' OR user_id = $2)
      ORDER BY user_id
        FOR UPDATE`,
    [orgId, userId],
  );
  const target = rows.find((row) => row.user_id === userId);
  // Removed by a request that finished while this one waited.
  if (!target) throw notFound();
  const ownerIds = rows.filter((row) => row.role === 'owner').map((row) => row.user_id);
  return { role: target.role, otherOwners: ownerIds.filter((id) => id !== userId).length, ownerIds };
}

function lastOwner() {
  return conflict('last_owner', 'An organization must keep at least one owner');
}

/** The orgs module: orgs and their members. */
export function register(app: FastifyInstance): void {
  // POST /api/orgs
  userRoute(app, {
    method: 'POST',
    path: '/api/orgs',
    body: v.object({
      name: v.string({ min: 1, max: 200 }),
      slug: v.string({
        min: 3,
        max: 40,
        pattern: /^[a-z0-9-]{3,40}$/,
        patternHint: 'must be 3 to 40 lower-case letters, digits or hyphens',
      }),
    }),
    handler: async (ctx) => {
      const org = await withTransaction(async (tx) => {
        const row = await tx.maybeOne<OrgRow>(
          `INSERT INTO orgs (name, slug) VALUES ($1, $2)
           ON CONFLICT (slug) DO NOTHING
           RETURNING *`,
          [ctx.body.name, ctx.body.slug],
        );
        if (!row) throw conflict('slug_taken', 'This slug is already in use');
        await tx.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`, [row.id, ctx.user.id]);
        return row;
      });
      return created({ org: serializeOrg(org) });
    },
  });

  // GET /api/orgs: the caller's orgs, oldest org first, each with the caller's role.
  userRoute(app, {
    method: 'GET',
    path: '/api/orgs',
    paginated: true,
    handler: async (ctx) => {
      const rows = await db.rows<OrgRow & { role: Role }>(
        `SELECT o.id, o.seq, o.name, o.slug, o.created_at, m.role
           FROM memberships m
           JOIN orgs o ON o.id = m.org_id
          WHERE m.user_id = $1 AND o.seq > $2
          ORDER BY o.seq
          LIMIT $3`,
        [ctx.user.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, serializeOrgWithRole));
    },
  });

  // GET /api/orgs/{orgId}
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId',
    roles: ANY_MEMBER,
    handler: async (ctx) => ok({ org: serializeOrg(ctx.org) }),
  });

  // GET /api/orgs/{orgId}/members: oldest membership first.
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/members',
    roles: ANY_MEMBER,
    paginated: true,
    handler: async (ctx) => {
      const rows = await db.rows<MemberRow>(
        `${MEMBER_SELECT} WHERE m.org_id = $1 AND m.seq > $2 ORDER BY m.seq LIMIT $3`,
        [ctx.org.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, (row) => serializeMember(row, row.role)));
    },
  });

  // POST /api/orgs/{orgId}/members
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/members',
    roles: OWNER_ONLY,
    // D1a: once `email` is well formed, an email with no user is 404 even
    // when the rest of the body is not valid. So the email is read first,
    // the user is looked up, and only then is the whole body checked.
    body: v.namedFirst('email', v.email()),
    handler: async (ctx) => {
      const known = await db.maybeOne('SELECT 1 FROM users WHERE email = $1', [ctx.body.named]);
      if (!known) throw notFound('No user has this email');
      const body = addMemberBody.parse(ctx.body.raw, '');
      const result = await withTransaction(async (tx) => {
        await requireOwnerInLock(tx, ctx.org.id, ctx.user.id, await lockOwners(tx, ctx.org.id));
        const user = await tx.maybeOne<UserRow>('SELECT * FROM users WHERE email = $1', [body.email]);
        if (!user) throw notFound('No user has this email');
        const added = await tx.maybeOne<{ role: Role }>(
          `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)
           ON CONFLICT (org_id, user_id) DO NOTHING
           RETURNING role`,
          [ctx.org.id, user.id, body.role],
        );
        if (!added) throw conflict('already_member', 'This user is already a member');
        return { user, role: added.role };
      });
      return created(serializeMember(result.user, result.role));
    },
  });

  // PATCH /api/orgs/{orgId}/members/{userId}
  orgRoute(app, {
    method: 'PATCH',
    path: '/api/orgs/:orgId/members/:userId',
    roles: OWNER_ONLY,
    load: async (ctx) => ({ member: await loadMember(ctx.org.id, ctx.params.userId as string) }),
    body: v.object({ role: roleSchema }),
    handler: async (ctx) => {
      const { member } = ctx.res;
      const role = ctx.body.role;
      await withTransaction(async (tx) => {
        const current = await lockForOwnerChange(tx, ctx.org.id, member.id);
        if (current.role === 'owner' && role !== 'owner' && current.otherOwners === 0) throw lastOwner();
        await requireOwnerInLock(tx, ctx.org.id, ctx.user.id, current.ownerIds);
        if (current.role !== role) {
          await tx.query('UPDATE memberships SET role = $3 WHERE org_id = $1 AND user_id = $2', [ctx.org.id, member.id, role]);
        }
      });
      return ok(serializeMember(member, role));
    },
  });

  // DELETE /api/orgs/{orgId}/members/{userId}
  orgRoute(app, {
    method: 'DELETE',
    path: '/api/orgs/:orgId/members/:userId',
    roles: OWNER_ONLY,
    load: async (ctx) => ({ member: await loadMember(ctx.org.id, ctx.params.userId as string) }),
    handler: async (ctx) => {
      const { member } = ctx.res;
      await withTransaction(async (tx) => {
        const current = await lockForOwnerChange(tx, ctx.org.id, member.id);
        if (current.role === 'owner' && current.otherOwners === 0) throw lastOwner();
        await requireOwnerInLock(tx, ctx.org.id, ctx.user.id, current.ownerIds);
        await tx.query('DELETE FROM memberships WHERE org_id = $1 AND user_id = $2', [ctx.org.id, member.id]);
      });
      return noContent();
    },
  });
}
