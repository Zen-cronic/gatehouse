import type { Role } from './rows';

// The team rules that need no database (Addendum A). Modules import these
// through src/shared/access.ts, which adds the functions that read and lock.
//
// This file has only type imports so that a test can load it directly.

/** What one caller may reach in one org. Build it with `loadAccess` or `lockAccess`. */
export interface Access {
  /** The org and the caller this was built for. */
  orgId: string;
  userId: string;
  role: Role;
  /** True for an owner and for staff who belong to no team: every event of the org. */
  unrestricted: boolean;
  /** Ids of every team in the subtree of a team the caller belongs to. Empty for an owner. */
  covered: ReadonlySet<string>;
  /** Ids of every team in the subtree of a team where the caller is `lead`. Empty for an owner. */
  led: ReadonlySet<string>;
}

/**
 * Pure: builds the access of a caller from the rows of the subtree walk.
 * Exported for tests; modules call `loadAccess`.
 */
export function buildAccess(
  orgId: string,
  userId: string,
  role: Role,
  subtree: ReadonlyArray<{ id: string; led: boolean }>,
): Access {
  if (role === 'owner') return { orgId, userId, role, unrestricted: true, covered: new Set(), led: new Set() };
  const covered = new Set<string>();
  const led = new Set<string>();
  for (const team of subtree) {
    covered.add(team.id);
    if (team.led) led.add(team.id);
  }
  // A caller's own teams are always in the walk, so no rows means no team.
  return { orgId, userId, role, unrestricted: covered.size === 0, covered, led };
}

/** May the caller see an event of this team? `null` is an event with no team. */
export function canSee(access: Access, teamId: string | null): boolean {
  return access.unrestricted || teamId === null || access.covered.has(teamId);
}

/**
 * Does the caller lead events of this team? False for an event with no
 * team, and false for an owner (an owner's rights come from the role:
 * use `mayHandleMoney`, or check `access.role` yourself).
 */
export function leads(access: Access, teamId: string | null): boolean {
  return teamId !== null && access.led.has(teamId);
}

/** May the caller refund, or read the ledger entries of, an event of this team? An owner, or its lead. */
export function mayHandleMoney(access: Access, teamId: string | null): boolean {
  return access.role === 'owner' || leads(access, teamId);
}

/** Is the caller `lead` of at least one team? */
export function isLeadAnywhere(access: Access): boolean {
  return access.led.size > 0;
}

/** A SQL condition and the values for its parameters. */
export interface SqlCondition {
  /** A boolean SQL expression, in brackets, safe to put after AND. */
  sql: string;
  /** The values for the two parameters the expression uses: append them to your own. */
  params: unknown[];
}

function teamColumn(column: string): string {
  // The column comes from code, never from a request. This guards against a slip.
  if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(column)) throw new Error('Not a column name');
  return column;
}

// The two list conditions below decide everything inside the statement they
// are put in: the caller's org role and teams are read by that statement,
// from the same snapshot as the rows it lists. Nothing is taken from the
// sets in `Access`, which may be a moment older; `access` only says which
// org and which caller. Each sub-select is independent of the listed row,
// so the database works it out once per statement, not once per row, and
// the team test is a plain "team_id IN (ids)".

function isOwnerSql(org: string, user: string): string {
  return `EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = ${org} AND m.user_id = ${user} AND m.role = 'owner')`;
}

/** Ids of the caller's teams (all of them, or only where they are lead) and of every team below those. */
function subtreeSql(org: string, user: string, leadOnly: boolean): string {
  return `WITH RECURSIVE walk AS (
      SELECT tm.team_id AS id, 1 AS depth
        FROM team_memberships tm
       WHERE tm.org_id = ${org} AND tm.user_id = ${user}${leadOnly ? " AND tm.role = 'lead'" : ''}
      UNION ALL
      SELECT t.id, walk.depth + 1
        FROM teams t
        JOIN walk ON t.parent_team_id = walk.id
       WHERE t.org_id = ${org} AND walk.depth < 8
    )
    SELECT walk.id FROM walk`;
}

/**
 * For lists: "the caller may see this event", as a condition on the column
 * that holds the event's `team_id` (for example 'e.team_id'). It always
 * uses exactly two parameters, numbered `firstParam` and `firstParam + 1`.
 *
 * What it is, by caller, as the statement finds them at that moment:
 *   - an owner: always true;
 *   - staff in no team: always true;
 *   - staff in at least one team: true for an event with no team and for an
 *     event whose team is in the subtree of one of their teams;
 *   - someone who is not (or no longer) a member of the org: always false.
 *
 *   const seen = coveredEventsSql(ctx.access, 'e.team_id', 3);
 *   db.rows(
 *     `SELECT e.* FROM events e WHERE e.org_id = $1 AND e.seq > $2 AND ${seen.sql} ORDER BY e.seq`,
 *     [orgId, after, ...seen.params],
 *   );
 */
export function coveredEventsSql(access: Access, column: string, firstParam: number): SqlCondition {
  const name = teamColumn(column);
  const org = `$${firstParam}::uuid`;
  const user = `$${firstParam + 1}::uuid`;
  const sql = `(
    ${isOwnerSql(org, user)}
    OR (
      EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = ${org} AND m.user_id = ${user})
      AND (
        ${name} IS NULL
        OR NOT EXISTS (SELECT 1 FROM team_memberships tm WHERE tm.org_id = ${org} AND tm.user_id = ${user})
        OR ${name} IN (${subtreeSql(org, user, false)})
      )
    )
  )`;
  return { sql, params: [access.orgId, access.userId] };
}

/**
 * For lists of money (the ledger): "the caller may handle this event's
 * money", as a condition on the event's `team_id` column. It always uses
 * exactly two parameters, numbered `firstParam` and `firstParam + 1`.
 *
 * What it is, by caller, as the statement finds them at that moment:
 *   - an owner: always true. The statement itself checks the owner role, so
 *     you do not branch on the role, and no flag in memory can open it;
 *   - anyone else: true only for an event whose team is in the subtree of a
 *     team where they are `lead`. So it is false for an event with no team,
 *     and false for every event when they lead nothing (staff in no team,
 *     plain team members, someone removed from the org).
 *
 * It filters rows; it does not answer "may this caller use the route at
 * all". That is `access.role === 'owner' || isLeadAnywhere(access)` in the
 * route's `authorize`.
 */
export function ledEventsSql(access: Access, column: string, firstParam: number): SqlCondition {
  const name = teamColumn(column);
  const org = `$${firstParam}::uuid`;
  const user = `$${firstParam + 1}::uuid`;
  const sql = `(
    ${isOwnerSql(org, user)}
    OR ${name} IN (${subtreeSql(org, user, true)})
  )`;
  return { sql, params: [access.orgId, access.userId] };
}
