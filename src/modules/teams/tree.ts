import type { Queryable } from '../../db/pool';
import type { TeamRow } from '../../shared/rows';

// Questions about the shape of an org's team tree. The callers hold the
// org's team tree lock (src/shared/access.ts), so the answers stay true
// until their transaction ends.

/** A root team is level 1; teams nest to this level (Addendum A). */
export const MAX_TEAM_DEPTH = 5;

// Deeper than any tree the API allows: it only stops a runaway walk.
const WALK_LIMIT = 16;

/** A team of this org, or null. A team of another org is null too. */
export function findTeam(q: Queryable, orgId: string, teamId: string): Promise<TeamRow | null> {
  return q.maybeOne<TeamRow>('SELECT * FROM teams WHERE id = $1 AND org_id = $2', [teamId, orgId]);
}

/** The ids of a team and of every team above it, the team itself first. Its length is the team's level. */
export async function lineOf(q: Queryable, teamId: string): Promise<string[]> {
  const rows = await q.rows<{ id: string }>(
    `WITH RECURSIVE line AS (
       SELECT id, parent_team_id, 1 AS n FROM teams WHERE id = $1
       UNION ALL
       SELECT t.id, t.parent_team_id, line.n + 1
         FROM teams t
         JOIN line ON t.id = line.parent_team_id
        WHERE line.n < ${WALK_LIMIT}
     )
     SELECT id FROM line ORDER BY n`,
    [teamId],
  );
  return rows.map((row) => row.id);
}

/** How many levels a team's subtree spans: 1 for a team with no children. */
export async function heightOf(q: Queryable, teamId: string): Promise<number> {
  const row = await q.one<{ height: number }>(
    `WITH RECURSIVE down AS (
       SELECT id, 1 AS n FROM teams WHERE id = $1
       UNION ALL
       SELECT t.id, down.n + 1
         FROM teams t
         JOIN down ON t.parent_team_id = down.id
        WHERE down.n < ${WALK_LIMIT}
     )
     SELECT COALESCE(max(n), 0)::int AS height FROM down`,
    [teamId],
  );
  return row.height;
}

/**
 * A17: is `targetUserId` already in a team that the caller may speak for
 * here? That is a team inside the subtree of a team which the caller leads
 * and which contains `teamId` (the team itself or one above it).
 */
export async function isInCallersSubtree(q: Queryable, orgId: string, callerId: string, teamId: string, targetUserId: string): Promise<boolean> {
  const row = await q.one<{ found: boolean }>(
    `WITH RECURSIVE line AS (
       SELECT id, parent_team_id, 1 AS n FROM teams WHERE id = $3 AND org_id = $1
       UNION ALL
       SELECT t.id, t.parent_team_id, line.n + 1
         FROM teams t
         JOIN line ON t.id = line.parent_team_id
        WHERE line.n < ${WALK_LIMIT}
     ),
     -- The teams the caller leads that contain the target team.
     led AS (
       SELECT line.id
         FROM line
         JOIN team_memberships tm ON tm.team_id = line.id
        WHERE tm.user_id = $2 AND tm.role = 'lead'
     ),
     -- Everything below those.
     sub AS (
       SELECT id, 1 AS n FROM led
       UNION ALL
       SELECT t.id, sub.n + 1
         FROM teams t
         JOIN sub ON t.parent_team_id = sub.id
        WHERE sub.n < ${WALK_LIMIT}
     )
     SELECT EXISTS (
       SELECT 1
         FROM team_memberships tm
         JOIN sub ON sub.id = tm.team_id
        WHERE tm.org_id = $1 AND tm.user_id = $4
     ) AS found`,
    [orgId, callerId, teamId, targetUserId],
  );
  return row.found;
}

/** How many teams of the org a user is in. */
export async function teamCountOf(q: Queryable, orgId: string, userId: string): Promise<number> {
  const row = await q.one<{ n: number }>(
    'SELECT count(*)::int AS n FROM team_memberships WHERE org_id = $1 AND user_id = $2',
    [orgId, userId],
  );
  return row.n;
}
