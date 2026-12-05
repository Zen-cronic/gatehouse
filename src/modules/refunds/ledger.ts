import { db } from '../../db/pool';
import { forbidden, notFound } from '../../http/errors';
import type { LedgerEntryRow, Role } from '../../shared/rows';

// The ledger route: GET /api/orgs/{orgId}/ledger.
//
// The page and the summary come from one statement, so they are read from
// one snapshot of the table: a payment or a refund that commits while the
// request runs is in both or in neither. The summary is always computed from
// the entries themselves, over the whole org, never kept as a running total
// that could drift from them.
//
// The same statement reads the caller's membership, and the totals and the
// page are empty unless that row says owner. So the money returned always
// comes from a snapshot in which the caller is an owner of the org: an owner
// removed or demoted between the route's role check and this read gets a 404
// or a 403, and no entry leaves the database for them.

export interface LedgerSummary {
  /** The sum of every `payment` entry of the org. */
  gross_cents: number;
  /** The sum of every `refund` entry of the org. */
  refunded_cents: number;
  /** gross_cents - refunded_cents. */
  net_cents: number;
}

export interface LedgerPage {
  /** Up to `limit + 1` entries after the cursor, oldest first. */
  rows: LedgerEntryRow[];
  summary: LedgerSummary;
}

interface LedgerPageRow {
  /** The caller's role in the org in this snapshot, or null when they are not a member. */
  caller_role: Role | null;
  gross_cents: number;
  refunded_cents: number;
  net_cents: number;
  id: string | null;
  seq: number | null;
  org_id: string | null;
  order_id: string | null;
  refund_id: string | null;
  type: LedgerEntryRow['type'] | null;
  amount_cents: number | null;
  created_at: Date | null;
}

/**
 * One page of an org's ledger and the summary of the whole org, for a
 * caller who is an owner of the org at the moment of the read. A caller who
 * is no longer a member gets 404 and one who is no longer an owner 403.
 *
 * The totals are answered from the index on (org_id, type) that carries
 * amount_cents, and the page from the index on (org_id, seq). The left join
 * returns one row of totals even when the page is empty.
 */
export async function readLedgerPage(orgId: string, userId: string, after: number, limit: number): Promise<LedgerPage> {
  const result = await db.rows<LedgerPageRow>(
    `WITH me AS (
       SELECT role FROM memberships WHERE org_id = $1 AND user_id = $4
     ),
     totals AS (
       SELECT COALESCE(SUM(amount_cents) FILTER (WHERE type = 'payment'), 0)::bigint AS gross_cents,
              COALESCE(SUM(amount_cents) FILTER (WHERE type = 'refund'), 0)::bigint AS refunded_cents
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
     SELECT (SELECT role FROM me) AS caller_role,
            t.gross_cents,
            t.refunded_cents,
            (t.gross_cents - t.refunded_cents)::bigint AS net_cents,
            p.id, p.seq, p.org_id, p.order_id, p.refund_id, p.type, p.amount_cents, p.created_at
       FROM totals t
       LEFT JOIN page p ON true
      ORDER BY p.seq`,
    [orgId, after, limit + 1, userId],
  );
  const first = result[0];
  if (!first) throw new Error('The ledger query returned no totals');
  if (first.caller_role === null) throw notFound();
  if (first.caller_role !== 'owner') throw forbidden();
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
    },
  };
}
