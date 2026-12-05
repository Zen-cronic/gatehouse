import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { forbidden, notFound } from '../../http/errors';
import type { OrgGateContext } from '../../http/route';
import { canSee, lockAccess } from '../../shared/access';
import type { Access } from '../../shared/access';
import type { EventRow, Role } from '../../shared/rows';

/**
 * Stage 2 for every org door route: the event named by the path, scoped to
 * the org named by the path and to what the caller's teams let them see
 * (Addendum A rule 8). Another org's event, an unknown one, or one the caller
 * cannot see is the same 404, before any body problem (D1).
 */
export async function loadOrgEvent(ctx: OrgGateContext): Promise<{ event: EventRow }> {
  const event = await db.maybeOne<EventRow>('SELECT * FROM events WHERE id = $1 AND org_id = $2', [
    ctx.params.eventId,
    ctx.org.id,
  ]);
  if (!event || !canSee(ctx.access, event.team_id)) throw notFound();
  return { event };
}

/**
 * Inside a write transaction, as its first step: the caller's access as it is
 * now, through the shared seam. `lockAccess` share-locks the membership and
 * the org's team tree, so a removal, a role change or a team change waits for
 * this transaction; one that came first is seen here. A caller no longer in
 * the org gets 404 (from the seam), one whose role no longer allows the
 * action 403. Check the event's team with `assertCanSee` once it is read
 * under the event lock.
 */
export async function lockDoorAccess(tx: Tx, orgId: string, userId: string, roles: readonly Role[]): Promise<Access> {
  const access = await lockAccess(tx, orgId, userId);
  if (!roles.includes(access.role)) throw forbidden();
  return access;
}

/** An event the caller cannot see (any more) is a 404, like an unknown one. */
export function assertCanSee(access: Access, teamId: string | null): void {
  if (!canSee(access, teamId)) throw notFound();
}
