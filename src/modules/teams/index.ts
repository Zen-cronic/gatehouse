import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { pgErrorCode, withTransaction } from '../../db/tx';
import { badRequest, conflict, forbidden, notFound, validationError } from '../../http/errors';
import { ANY_MEMBER, created, noContent, ok, orgRoute, OWNER_ONLY } from '../../http/route';
import { isStorableText, v } from '../../http/validate';
import { isLeadAnywhere, leads, lockAccess, lockAccessForTeamUser, lockTeamTree } from '../../shared/access';
import { isUuid } from '../../shared/ids';
import type { Access } from '../../shared/access';
import type { TeamRole, TeamRow, UserRow } from '../../shared/rows';
import { serializeTeam, serializeTeamMember } from '../../shared/serializers';
import { findTeam, heightOf, isInCallersSubtree, lineOf, MAX_TEAM_DEPTH, teamCountOf } from './tree';

// The teams module (Addendum A): teams and their members. Who may see and
// lead what is decided in src/shared/access.ts; this module manages the tree
// and the memberships. Judgment calls are in docs/decisions/teams.md.
//
// Check order on every route (A1): 401, 404, 403, 400, then lookups of what
// the body names (404), then the limits on a lead (403), then 409.

type MemberUser = Pick<UserRow, 'id' | 'email' | 'name' | 'created_at'>;
type TeamMemberRow = MemberUser & { role: TeamRole; seq: number };

const TEAM_MEMBER_SELECT = `
  SELECT u.id, u.email, u.name, u.created_at, tm.role, tm.seq
    FROM team_memberships tm
    JOIN users u ON u.id = tm.user_id`;

// A2: required, trimmed, 1 to 200 characters.
const teamName = v.custom<string>((value, reject) => {
  if (typeof value !== 'string') return reject('must be a string');
  if (value.length > 2000) return reject('must be at most 200 characters');
  const name = value.trim();
  const length = [...name].length;
  if (length < 1) return reject('must not be empty');
  if (length > 200) return reject('must be at most 200 characters');
  if (!isStorableText(name)) return reject('contains characters that are not allowed');
  return name;
});

const teamRole = v.oneOf(['lead', 'member'] as const);

function tooDeep() {
  return badRequest('team_too_deep', `Teams nest at most ${MAX_TEAM_DEPTH} levels deep`);
}

function isOwner(access: Access): boolean {
  return access.role === 'owner';
}

/** The team named by `:teamId`, or 404. A team of another org is 404. */
async function loadTeam(orgId: string, teamId: string): Promise<TeamRow> {
  const team = await findTeam(db, orgId, teamId);
  if (!team) throw notFound();
  return team;
}

/**
 * The user whose teams are being changed, read after `lockAccessForTeamUser`
 * has locked their org membership row (A19). A user who is not a member of
 * the org is 404 (rule 1).
 */
async function readTeamUser(tx: Tx, orgId: string, userId: string): Promise<MemberUser> {
  const user = await tx.maybeOne<MemberUser>(
    `SELECT u.id, u.email, u.name, u.created_at
       FROM memberships m
       JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1 AND m.user_id = $2`,
    [orgId, userId],
  );
  if (!user) throw notFound();
  return user;
}

// Tree writes (create, move, delete) of one org wait here, in this process,
// in arrival order, and at most two of them are in the database at a time:
// the one that holds the org's tree lock and the one that gets it next. The
// lock already makes them run one after another; letting all of them wait
// for it inside the database had two costs. Each waiting write held a
// connection of the pool, so enough of them left none for the rest of the
// API. And the lock is granted in arrival order, so a write of another
// module (which takes it shared) waited behind every tree write in line.
const TREE_WRITES_IN_DATABASE = 2;
const treeWriteLines = new Map<string, { inDatabase: number; waiting: Array<() => void> }>();

/** Runs a tree write of an org in its own transaction, once the org's earlier tree writes leave it a place. */
async function treeWrite<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let line = treeWriteLines.get(orgId);
  if (!line) {
    line = { inDatabase: 0, waiting: [] };
    treeWriteLines.set(orgId, line);
  }
  const waiting = line.waiting;
  if (line.inDatabase < TREE_WRITES_IN_DATABASE) line.inDatabase += 1;
  // The write that finishes hands its place to the first in line.
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await withTransaction(fn);
  } finally {
    const next = waiting.shift();
    if (next) {
      next();
    } else {
      line.inDatabase -= 1;
      // The map holds only orgs with a tree write in progress.
      if (line.inDatabase === 0) treeWriteLines.delete(orgId);
    }
  }
}

/** The teams module: the seven routes of Addendum A. */
export function register(app: FastifyInstance): void {
  // POST /api/orgs/{orgId}/teams
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/teams',
    roles: ANY_MEMBER,
    // Someone who could not create any team at all is refused before the body is read.
    authorize: (ctx) => {
      if (!isOwner(ctx.access) && !isLeadAnywhere(ctx.access)) throw forbidden();
    },
    body: v.object({
      name: teamName,
      parent_team_id: v.optional(v.nullable(v.uuid())),
    }),
    handler: async (ctx) => {
      const parentId = ctx.body.parent_team_id ?? null;
      const team = await treeWrite(ctx.org.id, async (tx) => {
        await lockTeamTree(tx, ctx.org.id);
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        if (!isOwner(access) && !isLeadAnywhere(access)) throw forbidden();
        let level = 1;
        if (parentId !== null) {
          // A parent of another org, or one that does not exist, is 404 for everyone.
          if (!(await findTeam(tx, ctx.org.id, parentId))) throw notFound();
          // A16: a lead creates only under a team they lead or one below it.
          if (!isOwner(access) && !leads(access, parentId)) throw forbidden();
          level = (await lineOf(tx, parentId)).length + 1;
        } else if (!isOwner(access)) {
          // Only an owner creates a root team.
          throw forbidden();
        }
        if (level > MAX_TEAM_DEPTH) throw tooDeep();
        return tx.one<TeamRow>(
          'INSERT INTO teams (org_id, name, parent_team_id) VALUES ($1, $2, $3) RETURNING *',
          [ctx.org.id, ctx.body.name, parentId],
        );
      });
      return created({ team: serializeTeam(team) });
    },
  });

  // GET /api/orgs/{orgId}/teams: every team of the org, oldest first (A3).
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/teams',
    roles: ANY_MEMBER,
    paginated: true,
    handler: async (ctx) => {
      const rows = await db.rows<TeamRow>(
        'SELECT * FROM teams WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
        [ctx.org.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, serializeTeam));
    },
  });

  // PATCH /api/orgs/{orgId}/teams/{teamId}: rename, move, or both. Owners only.
  orgRoute(app, {
    method: 'PATCH',
    path: '/api/orgs/:orgId/teams/:teamId',
    roles: OWNER_ONLY,
    load: async (ctx) => ({ team: await loadTeam(ctx.org.id, ctx.params.teamId as string) }),
    body: v.custom<{ name?: string; parent_team_id?: string | null }>((value) => {
      const body = v
        .object({ name: v.optional(teamName), parent_team_id: v.optional(v.nullable(v.uuid())) })
        .parse(value, '');
      // `undefined` means the key was left out; `null` is a value (make it a root).
      const result: { name?: string; parent_team_id?: string | null } = {};
      if (body.name !== undefined) result.name = body.name;
      if (Object.hasOwn(value as object, 'parent_team_id')) result.parent_team_id = body.parent_team_id ?? null;
      if (result.name === undefined && !('parent_team_id' in result)) {
        throw validationError('Send name, parent_team_id, or both');
      }
      return result;
    }),
    handler: async (ctx) => {
      const teamId = ctx.res.team.id;
      const team = await treeWrite(ctx.org.id, async (tx) => {
        await lockTeamTree(tx, ctx.org.id);
        const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
        if (!isOwner(access)) throw forbidden();
        const current = await tx.maybeOne<TeamRow>('SELECT * FROM teams WHERE id = $1 AND org_id = $2 FOR UPDATE', [
          teamId,
          ctx.org.id,
        ]);
        if (!current) throw notFound();

        let parentId = current.parent_team_id;
        if ('parent_team_id' in ctx.body) {
          parentId = ctx.body.parent_team_id ?? null;
          if (parentId !== null) {
            if (!(await findTeam(tx, ctx.org.id, parentId))) throw notFound();
            const line = await lineOf(tx, parentId);
            // The new parent is the team itself or sits below it (A4: before depth).
            if (line.includes(teamId)) {
              throw badRequest('team_cycle', 'A team cannot be moved under itself or one of its own descendants');
            }
            // The deepest team below the moved one must still be within the limit.
            if (line.length + (await heightOf(tx, teamId)) > MAX_TEAM_DEPTH) throw tooDeep();
          }
        }
        return tx.one<TeamRow>('UPDATE teams SET name = $2, parent_team_id = $3 WHERE id = $1 RETURNING *', [
          teamId,
          ctx.body.name ?? current.name,
          parentId,
        ]);
      });
      return ok({ team: serializeTeam(team) });
    },
  });

  // DELETE /api/orgs/{orgId}/teams/{teamId}. Owners only.
  orgRoute(app, {
    method: 'DELETE',
    path: '/api/orgs/:orgId/teams/:teamId',
    roles: OWNER_ONLY,
    load: async (ctx) => ({ team: await loadTeam(ctx.org.id, ctx.params.teamId as string) }),
    handler: async (ctx) => {
      const teamId = ctx.res.team.id;
      const notEmpty = () => conflict('team_not_empty', 'The team still has child teams or events');
      try {
        await treeWrite(ctx.org.id, async (tx) => {
          await lockTeamTree(tx, ctx.org.id);
          const access = await lockAccess(tx, ctx.org.id, ctx.user.id);
          if (!isOwner(access)) throw forbidden();
          const current = await tx.maybeOne('SELECT 1 FROM teams WHERE id = $1 AND org_id = $2 FOR UPDATE', [teamId, ctx.org.id]);
          if (!current) throw notFound();
          // A5: any event counts, whatever its status.
          const used = await tx.maybeOne(
            `SELECT 1 WHERE EXISTS (SELECT 1 FROM teams WHERE parent_team_id = $1)
                         OR EXISTS (SELECT 1 FROM events WHERE team_id = $1)`,
            [teamId],
          );
          if (used) throw notEmpty();
          // Its memberships go with it (ON DELETE CASCADE).
          await tx.query('DELETE FROM teams WHERE id = $1', [teamId]);
        });
      } catch (err) {
        // An event or a child that took this team at the same instant: the
        // foreign key refuses the delete, which is the same answer.
        if (pgErrorCode(err) === '23503') throw notEmpty();
        throw err;
      }
      return noContent();
    },
  });

  // GET /api/orgs/{orgId}/teams/{teamId}/members: oldest membership first (A3).
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/teams/:teamId/members',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ team: await loadTeam(ctx.org.id, ctx.params.teamId as string) }),
    paginated: true,
    handler: async (ctx) => {
      const rows = await db.rows<TeamMemberRow>(
        `${TEAM_MEMBER_SELECT} WHERE tm.team_id = $1 AND tm.org_id = $2 AND tm.seq > $3 ORDER BY tm.seq LIMIT $4`,
        [ctx.res.team.id, ctx.org.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, (row) => serializeTeamMember(row, row.role)));
    },
  });

  // POST /api/orgs/{orgId}/teams/{teamId}/members
  orgRoute(app, {
    method: 'POST',
    path: '/api/orgs/:orgId/teams/:teamId/members',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ team: await loadTeam(ctx.org.id, ctx.params.teamId as string) }),
    // A1, D1a: once `user_id` is well formed, a user who is not an org member
    // is 404 for every caller, before the caller's own 403 and before the
    // rest of the body is judged. Then: an owner, or a lead of this team or
    // of a team above it; anyone else is 403, whatever the body holds.
    authorizeWithBody: async (ctx) => {
      const userId = ctx.peek('user_id');
      if (isUuid(userId)) {
        const member = await db.maybeOne('SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2', [
          ctx.org.id,
          userId.toLowerCase(),
        ]);
        if (!member) throw notFound();
      }
      if (!isOwner(ctx.access) && !leads(ctx.access, ctx.res.team.id)) throw forbidden();
    },
    body: v.object({ user_id: v.uuid(), role: teamRole }),
    handler: async (ctx) => {
      const teamId = ctx.res.team.id;
      const result = await withTransaction(async (tx) => {
        // The tree lock, then the caller's and the target's membership rows
        // in ascending user id; a caller who is their own target takes one
        // lock, the stronger one. Every change to the target's teams waits here.
        // Rule 1 and A1: a target who is not an org member is 404, before a lead's limits.
        const access = await lockAccessForTeamUser(tx, ctx.org.id, ctx.user.id, ctx.body.user_id);
        const user = await readTeamUser(tx, ctx.org.id, ctx.body.user_id);
        // The team may have been deleted while the request waited.
        if (!(await findTeam(tx, ctx.org.id, teamId))) throw notFound();
        if (!isOwner(access) && !leads(access, teamId)) throw forbidden();
        if (!isOwner(access)) {
          // A17 and A18: a lead adds only someone already in a team of their
          // own subtree, which also means never a user's first team.
          if (!(await isInCallersSubtree(tx, ctx.org.id, ctx.user.id, teamId, user.id))) throw forbidden();
        }
        const added = await tx.maybeOne<{ role: TeamRole }>(
          `INSERT INTO team_memberships (team_id, user_id, org_id, role) VALUES ($1, $2, $3, $4)
           ON CONFLICT (team_id, user_id) DO NOTHING
           RETURNING role`,
          [teamId, user.id, ctx.org.id, ctx.body.role],
        );
        if (!added) throw conflict('already_member', 'This user is already in the team');
        return { user, role: added.role };
      });
      return created({ team_id: teamId, ...serializeTeamMember(result.user, result.role) });
    },
  });

  // DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId}
  orgRoute(app, {
    method: 'DELETE',
    path: '/api/orgs/:orgId/teams/:teamId/members/:userId',
    roles: ANY_MEMBER,
    // A1: someone who is not in the team is 404, before the caller's 403.
    load: async (ctx) => {
      const team = await loadTeam(ctx.org.id, ctx.params.teamId as string);
      const member = await db.maybeOne(
        'SELECT 1 FROM team_memberships WHERE team_id = $1 AND user_id = $2 AND org_id = $3',
        [team.id, ctx.params.userId, ctx.org.id],
      );
      if (!member) throw notFound();
      return { team };
    },
    authorize: (ctx) => {
      if (!isOwner(ctx.access) && !leads(ctx.access, ctx.res.team.id)) throw forbidden();
    },
    handler: async (ctx) => {
      const teamId = ctx.res.team.id;
      const userId = ctx.params.userId as string;
      await withTransaction(async (tx) => {
        // Removed from the org, or from the team, while the request waited.
        // The same locks in the same order as the add route.
        const access = await lockAccessForTeamUser(tx, ctx.org.id, ctx.user.id, userId);
        const member = await tx.maybeOne(
          'SELECT 1 FROM team_memberships WHERE team_id = $1 AND user_id = $2 AND org_id = $3 FOR UPDATE',
          [teamId, userId, ctx.org.id],
        );
        if (!member) throw notFound();
        if (!isOwner(access)) {
          if (!leads(access, teamId)) throw forbidden();
          // A18: only an owner takes a user out of their last team, the
          // caller's own included. Counted over every team of the org.
          if ((await teamCountOf(tx, ctx.org.id, userId)) <= 1) throw forbidden();
        }
        await tx.query('DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2', [teamId, userId]);
      });
      return noContent();
    },
  });
}
