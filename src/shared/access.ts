import type { Queryable, Tx } from '../db/pool';
import { notFound } from '../http/errors';
import { buildAccess } from './access-rules';
import type { Access } from './access-rules';
import type { OrgRow, Role } from './rows';

// Team access (Addendum A). This file is the only place where the team rules
// live: what a caller may see and what a caller leads. Modules ask it; they
// do not query teams themselves.
//
//   - An owner sees and manages everything.
//   - Staff in no team see every event of the org.
//   - Staff in at least one team see an event only if it has no team or its
//     team is in the subtree of a team they belong to ("covered").
//   - Someone who is `lead` of a team leads the events of that team's
//     subtree ("led"): they may also refund, read the ledger and manage their
//     own webhooks for those events. Nobody leads an event with no team.

export { buildAccess, canSee, coveredEventsSql, isLeadAnywhere, leads, ledEventsSql, mayHandleMoney } from './access-rules';
export type { Access, SqlCondition } from './access-rules';

// Deeper than any tree the API allows (5 levels): it only stops a runaway walk.
const MAX_WALK = 8;

/** A member of an org, as one statement found them: the org, their role and what their teams give them. */
export interface MemberAccess {
  org: OrgRow;
  role: Role;
  access: Access;
}

/**
 * The only read that access is built from. One statement answers three
 * things from one snapshot: is the caller a member of the org, with which
 * role, and (for staff) which teams are in the subtree of a team they belong
 * to. A removal deletes the caller's team rows with the membership, so teams
 * read by a later statement than the membership could be empty for someone
 * who is no longer a member, and "staff in no team" means unrestricted. Here
 * that cannot happen: no row means not a member, and the teams always belong
 * to the membership and the role on the same row. The teams of an owner are
 * not read.
 */
async function readMemberAccess(q: Queryable, orgId: string, userId: string): Promise<MemberAccess | null> {
  const rows = await q.rows<OrgRow & { role: Role; team_id: string | null; led: boolean | null }>(
    `WITH RECURSIVE walk AS (
       SELECT tm.team_id AS id, (tm.role = 'lead') AS led, 1 AS depth
         FROM team_memberships tm
        WHERE tm.org_id = $1 AND tm.user_id = $2
       UNION ALL
       SELECT t.id, walk.led, walk.depth + 1
         FROM teams t
         JOIN walk ON t.parent_team_id = walk.id
        WHERE t.org_id = $1 AND walk.depth < ${MAX_WALK}
     )
     SELECT o.id, o.seq, o.name, o.slug, o.created_at, m.role, s.id AS team_id, s.led
       FROM orgs o
       JOIN memberships m ON m.org_id = o.id
       LEFT JOIN LATERAL (
         SELECT walk.id, bool_or(walk.led) AS led FROM walk WHERE m.role <> 'owner' GROUP BY walk.id
       ) s ON true
      WHERE o.id = $1 AND m.user_id = $2`,
    [orgId, userId],
  );
  const first = rows[0];
  if (!first) return null;
  const subtree: Array<{ id: string; led: boolean }> = [];
  for (const row of rows) {
    if (row.team_id !== null) subtree.push({ id: row.team_id, led: row.led === true });
  }
  const org: OrgRow = { id: first.id, seq: first.seq, name: first.name, slug: first.slug, created_at: first.created_at };
  return { org, role: first.role, access: buildAccess(org.id, userId, first.role, subtree) };
}

/**
 * For the request pipeline: the org named by the path, the caller's role in
 * it and their access, from one statement. An org that does not exist and an
 * org the caller is not a member of look the same: 404 `not_found`.
 */
export async function loadMemberAccess(q: Queryable, orgId: string, userId: string): Promise<MemberAccess> {
  const member = await readMemberAccess(q, orgId, userId);
  if (!member) throw notFound();
  return member;
}

/**
 * The caller's access in an org, for a caller whose role was read a moment
 * ago. An owner costs no query: an owner's access comes from the role alone.
 * For staff, one statement reads the membership again together with the
 * teams, and the access is built from what that statement saw: the standard
 * 404 when the membership is gone, and the role it found when the role has
 * changed. The role passed in is never paired with teams read later.
 */
export async function loadAccess(q: Queryable, orgId: string, userId: string, role: Role): Promise<Access> {
  if (role === 'owner') return buildAccess(orgId, userId, role, []);
  const member = await readMemberAccess(q, orgId, userId);
  if (!member) throw notFound();
  return member.access;
}

/** The lock that orders changes to an org's team tree against the reads that rely on it. */
function teamTreeKey(orgId: string): string {
  return `teams:${orgId}`;
}

/** The line in front of one member's membership row (see `queueOnMembers`). */
function memberKey(orgId: string, userId: string): string {
  return `member:${orgId}:${userId.toLowerCase()}`;
}

/**
 * Takes this transaction's place in the line for the membership rows of the
 * given members, in ascending user id, and waits for its turn. Call it
 * before the row locks. 'shared' is for a write that only relies on the
 * member's row (`lockAccess` takes it for the caller); 'exclusive' is for a
 * change to that row or to that member's teams. The line is what keeps a
 * change from starving: PostgreSQL lets a new shared row lock join the ones
 * already held while an exclusive request waits, so behind a member who
 * writes without a pause (a door scanning tickets) a change to that member
 * waited for a gap that did not come. Advisory locks are granted in arrival
 * order, so the change waits only for the writes already in. The same idea
 * as `queueOnEvent` in the orders module.
 */
export async function queueOnMembers(
  tx: Tx,
  orgId: string,
  members: ReadonlyArray<{ userId: string; mode: 'shared' | 'exclusive' }>,
): Promise<void> {
  // One entry per member, the stronger mode when a member is named twice.
  const modes = new Map<string, 'shared' | 'exclusive'>();
  for (const member of members) {
    const id = member.userId.toLowerCase();
    if (member.mode === 'exclusive' || !modes.has(id)) modes.set(id, member.mode);
  }
  const ids = [...modes.keys()].sort();
  if (ids.length === 0) return;
  // One row per member, read in the order of the arrays, so the locks are
  // taken in ascending user id and the statement is the same for two members
  // and for two thousand. (One result column per member stopped at
  // PostgreSQL's limit of 1,664 columns: an org with more owners than that
  // could no longer change its members.)
  await tx.query(
    `SELECT CASE WHEN line.shared THEN pg_advisory_xact_lock_shared(hashtextextended(line.key, 0))
                 ELSE pg_advisory_xact_lock(hashtextextended(line.key, 0))
            END
       FROM (SELECT member.key, member.shared
               FROM unnest($1::text[], $2::boolean[]) WITH ORDINALITY AS member(key, shared, n)
              ORDER BY member.n
             OFFSET 0) AS line`,
    [ids.map((id) => memberKey(orgId, id)), ids.map((id) => modes.get(id) === 'shared')],
  );
}

/**
 * For a write: call it first inside the transaction. It share-locks the
 * caller's org membership row and reads the role and the teams again, so the
 * answer is what is true now, and it stays true until the transaction ends:
 * removing the caller from the org, changing their role or changing their
 * teams waits for this transaction, and so does a change to the team tree.
 * Throws the standard 404 when the caller is no longer a member. Check the
 * returned access (role, `canSee`, `leads`) before writing, and answer 404
 * or 403 as the pipeline would.
 */
export async function lockAccess(tx: Tx, orgId: string, userId: string): Promise<Access> {
  // The tree lock, then the caller's place in line for their membership row, in one statement.
  await tx.query(
    'SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0)), pg_advisory_xact_lock_shared(hashtextextended($2, 0))',
    [teamTreeKey(orgId), memberKey(orgId, userId)],
  );
  const member = await tx.maybeOne<{ role: Role }>(
    'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 FOR SHARE',
    [orgId, userId],
  );
  if (!member) throw notFound();
  return loadAccess(tx, orgId, userId, member.role);
}

/**
 * For the teams module only: `lockAccess` for a change to one user's teams
 * (adding them to a team or removing them from one). The lock order is the
 * same for every transaction that takes the tree lock and membership rows:
 * the tree lock first, then the members' places in line (`queueOnMembers`),
 * then the rows, both in ascending user id, each once and at the strongest
 * mode this transaction needs. The target's row is taken FOR
 * NO KEY UPDATE, so all changes to one user's teams run one after another;
 * the caller's row is shared, unless the caller is the target. Throws the
 * standard 404 when either of them is no longer a member of the org.
 */
export async function lockAccessForTeamUser(tx: Tx, orgId: string, callerId: string, targetId: string): Promise<Access> {
  await tx.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [teamTreeKey(orgId)]);
  // Their places in line before the rows, so the target's own writes cannot keep this change waiting.
  await queueOnMembers(tx, orgId, [
    { userId: callerId, mode: 'shared' },
    { userId: targetId, mode: 'exclusive' },
  ]);
  const caller = callerId.toLowerCase();
  const target = targetId.toLowerCase();
  let role: Role | undefined;
  for (const userId of caller === target ? [target] : [caller, target].sort()) {
    const strength = userId === target ? 'FOR NO KEY UPDATE' : 'FOR SHARE';
    const member = await tx.maybeOne<{ role: Role }>(
      `SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 ${strength}`,
      [orgId, userId],
    );
    if (!member) throw notFound();
    if (userId === caller) role = member.role;
  }
  if (!role) throw notFound();
  return loadAccess(tx, orgId, callerId, role);
}

/**
 * For the teams module only: taken before creating, moving or deleting a
 * team, so depth and cycle checks see a settled tree and no write is checked
 * against a tree that is changing under it. Take it before `lockAccess`.
 */
export async function lockTeamTree(tx: Tx, orgId: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [teamTreeKey(orgId)]);
}
