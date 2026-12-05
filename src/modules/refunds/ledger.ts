import { db } from '../../db/pool';
import type { LedgerEntryRow } from '../../shared/rows';

// The ledger route: GET /api/orgs/{orgId}/ledger.
//
// The page and the summary come from one statement, so they are read from
// one snapshot of the table: a payment or a refund that commits while the
// request runs is in both or in neither. The summary is always computed from
// the entries themselves, over the whole org, never kept as a running total
// that could drift from them.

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
 * One page of an org's ledger and the summary of the whole org.
 *
 * The totals are answered from the index on (org_id, type) that carries
 * amount_cents, and the page from the index on (org_id, seq). The left join
 * returns one row of totals even when the page is empty.
 */
export async function readLedgerPage(orgId: string, after: number, limit: number): Promise<LedgerPage> {
  const result = await db.rows<LedgerPageRow>(
    `WITH totals AS (
       SELECT COALESCE(SUM(amount_cents) FILTER (WHERE type = 'payment'), 0)::bigint AS gross_cents,
              COALESCE(SUM(amount_cents) FILTER (WHERE type = 'refund'), 0)::bigint AS refunded_cents
         FROM ledger_entries
        WHERE org_id = $1
     ),
     page AS (
       SELECT id, seq, org_id, order_id, refund_id, type, amount_cents, created_at
         FROM ledger_entries
        WHERE org_id = $1 AND seq > $2
        ORDER BY seq
        LIMIT $3
     )
     SELECT t.gross_cents,
            t.refunded_cents,
            (t.gross_cents - t.refunded_cents)::bigint AS net_cents,
            p.id, p.seq, p.org_id, p.order_id, p.refund_id, p.type, p.amount_cents, p.created_at
       FROM totals t
       LEFT JOIN page p ON true
      ORDER BY p.seq`,
    [orgId, after, limit + 1],
  );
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
    },
  };
}
