import { db } from '../../db/pool';
import { notFound } from '../../http/errors';
import type { OrgGateContext } from '../../http/route';
import type { EventRow } from '../../shared/rows';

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
