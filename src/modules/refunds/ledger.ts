import { db } from '../../db/pool';
import type { Queryable } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { forbidden, notFound } from '../../http/errors';
import { isLeadAnywhere, ledEventsSql, loadAccess } from '../../shared/access';
import type { Access } from '../../shared/access';
import type { LedgerEntryRow, Role } from '../../shared/rows';

// The ledger route: GET /api/orgs/{orgId}/ledger.
//
// The page and the summary come from one statement, so they are read from
// one snapshot of the table: a payment or a refund that commits while the
// request runs is in both or in neither. That includes the summary's
// `fees_cents` and `tax_cents` (Addendum B): each entry keeps the fee and tax
// part of its amount, and the summary subtracts what refunds paid back from
// what payments charged. The summary is always computed from
// the entries themselves, never kept as a running total that could drift
// from them, and it covers exactly the entries the caller may list.
//
// Who may read what is decided in the same snapshot as the entries:
//
//   - An owner sees every entry of the org. The owner statement reads the
//     caller's membership itself and returns nothing unless it says owner.
//   - A lead sees the entries of the events they lead (Addendum A). An entry
//     reaches its event through its order. The filter is the access seam's
//     `ledEventsSql`, which reads the caller's teams inside the statement.
//     The caller's membership and teams are read first in the same
//     repeatable-read transaction, to answer 404 or 403.
//
// So the money returned always comes from a moment at which the caller had
// the right to see it: someone removed, demoted or taken out of a team
// between the route's check and this read gets a 404, a 403 or fewer
// entries, never a figure they may not see.

export interface LedgerSummary {
  /** The sum of the `payment` entries the caller may list. */
  gross_cents: number;
  /** The sum of the `refund` entries the caller may list. */
  refunded_cents: number;
  /** gross_cents - refunded_cents. */
  net_cents: number;
  /** Fees charged and not refunded: the fees of the `payment` entries minus the fees paid back by `refund` entries (Addendum B). */
  fees_cents: number;
  /** Tax charged and not refunded, worked out the same way. */
  tax_cents: number;
}

export interface LedgerPage {
  /** Up to `limit + 1` entries after the cursor, oldest first. */
  rows: LedgerEntryRow[];
  summary: LedgerSummary;
}

interface LedgerPageRow {
  /** Only in the owner statement: the caller's role in this snapshot, or null when not a member. */
  caller_role?: Role | null;
  gross_cents: number;
  refunded_cents: number;
  net_cents: number;
  fees_cents: number;
  tax_cents: number;
  id: string | null;
  seq: number | null;
  org_id: string | null;
  order_id: string | null;
  refund_id: string | null;
  type: LedgerEntryRow['type'] | null;
  amount_cents: number | null;
  created_at: Date | null;
}

// Both statements end the same way: one row of totals, joined to the page.
// The left join returns the totals even when the page is empty.
const TOTALS_AND_PAGE = `
            t.gross_cents,
            t.refunded_cents,
            (t.gross_cents - t.refunded_cents)::bigint AS net_cents,
            t.fees_cents,
            t.tax_cents,
            p.id, p.seq, p.org_id, p.order_id, p.refund_id, p.type, p.amount_cents, p.created_at
       FROM totals t
       LEFT JOIN page p ON true
      ORDER BY p.seq`;

function toPage(result: LedgerPageRow[]): LedgerPage {
  const first = result[0];
  if (!first) throw new Error('The ledger query returned no totals');
  const rows: LedgerEntryRow[] = [];
  for (const row of result) {
    if (row.id === null || row.seq === null || row.org_id === null || row.order_id === null) continue;
    if (row.type === null || row.amount_cents === null || row.created_at === null) continue;
    rows.push({
      id: row.id,
      seq: row.seq,
      org_id: row.org_id,
      order_id: row.order_id,
      refund_id: row.refund_id,
      type: row.type,
      amount_cents: row.amount_cents,
      created_at: row.created_at,
    });
  }
  return {
    rows,
    summary: {
      gross_cents: first.gross_cents,
      refunded_cents: first.refunded_cents,
      net_cents: first.net_cents,
      fees_cents: first.fees_cents,
      tax_cents: first.tax_cents,
    },
  };
}

/**
 * The whole org's ledger, for an owner. The statement reads the caller's
 * membership and its totals and page are empty unless that row says owner;
 * the role it found is returned with the page.
 *
 * The totals are answered from the index on (org_id, type) that carries
 * amount_cents, fees_cents and tax_cents, and the page from the index on
 * (org_id, seq).
 */
async function readOwnerLedger(
  orgId: string,
  userId: string,
  after: number,
  limit: number,
): Promise<{ callerRole: Role | null; page: LedgerPage }> {
  const result = await db.rows<LedgerPageRow>(
    `WITH me AS (
       SELECT role FROM memberships WHERE org_id = $1 AND user_id = $4
     ),
     totals AS (
       SELECT COALESCE(SUM(amount_cents) FILTER (WHERE type = 'payment'), 0)::bigint AS gross_cents,
              COALESCE(SUM(amount_cents) FILTER (WHERE type = 'refund'), 0)::bigint AS refunded_cents,
              COALESCE(SUM(CASE WHEN type = 'payment' THEN fees_cents ELSE -fees_cents END), 0)::bigint AS fees_cents,
              COALESCE(SUM(CASE WHEN type = 'payment' THEN tax_cents ELSE -tax_cents END), 0)::bigint AS tax_cents
         FROM ledger_entries
        WHERE org_id = $1 AND EXISTS (SELECT 1 FROM me WHERE role = 'owner')
     ),
     page AS (
       SELECT id, seq, org_id, order_id, refund_id, type, amount_cents, created_at
         FROM ledger_entries
        WHERE org_id = $1 AND seq > $2 AND EXISTS (SELECT 1 FROM me WHERE role = 'owner')
        ORDER BY seq
        LIMIT $3
     )
     SELECT (SELECT role FROM me) AS caller_role,${TOTALS_AND_PAGE}`,
    [orgId, after, limit + 1, userId],
  );
  return { callerRole: result[0]?.caller_role ?? null, page: toPage(result) };
}

/**
 * The entries of the events the caller leads, and the summary of exactly
 * those entries. An entry belongs to the event of its order. The filter is
 * applied before the limit, so every page is full of the caller's own
 * entries, and the same filter is under the totals.
 *
 * The entries are walked on the index on (org_id, seq); each one reaches its
 * order and its event by primary key, and the led teams are worked out once
 * for the statement.
 */
async function readLedLedger(q: Queryable, access: Access, after: number, limit: number): Promise<LedgerPage> {
  const led = ledEventsSql(access, 'e.team_id', 4);
  const result = await q.rows<LedgerPageRow>(
    `WITH totals AS (
       SELECT COALESCE(SUM(l.amount_cents) FILTER (WHERE l.type = 'payment'), 0)::bigint AS gross_cents,
              COALESCE(SUM(l.amount_cents) FILTER (WHERE l.type = 'refund'), 0)::bigint AS refunded_cents,
              COALESCE(SUM(CASE WHEN l.type = 'payment' THEN l.fees_cents ELSE -l.fees_cents END), 0)::bigint AS fees_cents,
              COALESCE(SUM(CASE WHEN l.type = 'payment' THEN l.tax_cents ELSE -l.tax_cents END), 0)::bigint AS tax_cents
         FROM ledger_entries l
         JOIN orders o ON o.id = l.order_id
         JOIN events e ON e.id = o.event_id
        WHERE l.org_id = $1 AND ${led.sql}
     ),
     page AS (
       SELECT l.id, l.seq, l.org_id, l.order_id, l.refund_id, l.type, l.amount_cents, l.created_at
         FROM ledger_entries l
         JOIN orders o ON o.id = l.order_id
         JOIN events e ON e.id = o.event_id
        WHERE l.org_id = $1 AND l.seq > $2 AND ${led.sql}
        ORDER BY l.seq
        LIMIT $3
     )
     SELECT${TOTALS_AND_PAGE}`,
    [access.orgId, after, limit + 1, ...led.params],
  );
  return toPage(result);
}

/**
 * One page of the ledger and its summary, for the caller the pipeline let
 * through: an owner, or a lead of at least one team.
 *
 * An owner is served by one statement. If that statement finds the caller
 * is no longer an owner, or the caller was not one to begin with, the answer
 * is decided again from a single snapshot: the membership (404 when gone),
 * the teams (403 when they lead nothing), then the led entries.
 */
export async function readLedgerPage(access: Access, after: number, limit: number): Promise<LedgerPage> {
  if (access.role === 'owner') {
    const read = await readOwnerLedger(access.orgId, access.userId, after, limit);
    if (read.callerRole === 'owner') return read.page;
    if (read.callerRole === null) throw notFound();
  }
  return withTransaction(
    async (tx) => {
      const member = await tx.maybeOne<{ role: Role }>(
        'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2',
        [access.orgId, access.userId],
      );
      if (!member) throw notFound();
      const now = await loadAccess(tx, access.orgId, access.userId, member.role);
      if (now.role !== 'owner' && !isLeadAnywhere(now)) throw forbidden();
      return readLedLedger(tx, now, after, limit);
    },
    { isolation: 'repeatable read' },
  );
}
