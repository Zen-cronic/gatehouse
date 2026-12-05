import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { forbidden, notFound } from '../../http/errors';
import type { OrgGateContext } from '../../http/route';
import type { EventRow, Role } from '../../shared/rows';

/**
 * Stage 2 for every org door route: the event named by the path, scoped to
 * the org named by the path. Another org's event, or an unknown one, is 404.
 */
export async function loadOrgEvent(ctx: OrgGateContext): Promise<{ event: EventRow }> {
  const event = await db.maybeOne<EventRow>('SELECT * FROM events WHERE id = $1 AND org_id = $2', [
    ctx.params.eventId,
    ctx.org.id,
  ]);
  if (!event) throw notFound();
  return { event };
}

/**
 * Inside a write transaction: share-locks the caller's membership so the
 * write is ordered against a removal or a role change. A member removed
 * before this point gets 404, one whose role no longer allows the action 403;
 * a removal that comes later waits until this transaction ends.
 */
export async function lockCallerMembership(tx: Tx, orgId: string, userId: string, roles: readonly Role[]): Promise<void> {
  const member = await tx.maybeOne<{ role: Role }>(
    'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 FOR SHARE',
    [orgId, userId],
  );
  if (!member) throw notFound();
  if (!roles.includes(member.role)) throw forbidden();
}
