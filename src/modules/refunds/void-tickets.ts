import type { Tx } from '../../db/pool';
import type { RefundRow } from '../../shared/rows';

// Voiding tickets and paying them back. The refund route and an event
// cancellation both go through these three steps, in this order, inside one
// transaction:
//
//   1. insertRefunds       one `refunds` row per refund
//   2. voidTickets         the gate: one UPDATE that changes only tickets
//                          that are not void yet, checked against what the
//                          caller expects, ticket by ticket and cent by cent
//   3. writeRefundEntries  one `refund` ledger entry per refund row
//
// A ticket is paid back only by the statement that makes it void, and that
// statement refuses a ticket that is already void. So whatever races with it
// (another refund, a check-in, an event cancellation), no ticket is paid back
// twice and no amount reaches the ledger that the voided tickets do not add
// up to. A void ticket never changes again: a database trigger (migration
// 0300) refuses any later update of it.
//
// Money is whole cents. Sums are made here over safe integers, or in SQL as
// SUM(...)::bigint, never through a fraction.

/** Adds whole cents. Throws when a value is not a whole, non-negative, exact number. */
export function sumCents(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('An amount is not a whole number of cents');
    total += value;
    if (!Number.isSafeInteger(total)) throw new Error('A sum of cents is too large to be exact');
  }
  return total;
}

export interface NewRefund {
  /** Chosen by the caller (newId), so the tickets can point at it in the voiding statement. */
  id: string;
  orderId: string;
  /** The tickets this refund pays back, in the order they are reported. */
  ticketIds: string[];
  /** The sum of those tickets' prices. */
  amountCents: number;
}

/** Writes the refund rows, in the order given, and returns them in that order. */
export async function insertRefunds(
  tx: Tx,
  scope: { orgId: string; reason: RefundRow['reason'] },
  refunds: readonly NewRefund[],
): Promise<RefundRow[]> {
  if (refunds.length === 0) return [];
  const rows = await tx.rows<RefundRow>(
    `INSERT INTO refunds (id, org_id, order_id, amount_cents, ticket_ids, reason)
     SELECT r.id, $1, r.order_id, r.amount_cents, r.ticket_ids, $2
       FROM jsonb_to_recordset($3::jsonb)
            AS r (id uuid, order_id uuid, amount_cents bigint, ticket_ids uuid[], n int)
      ORDER BY r.n
     RETURNING *`,
    [
      scope.orgId,
      scope.reason,
      JSON.stringify(
        refunds.map((refund, n) => ({
          n,
          id: refund.id,
          order_id: refund.orderId,
          amount_cents: refund.amountCents,
          ticket_ids: refund.ticketIds,
        })),
      ),
    ],
  );
  if (rows.length !== refunds.length) throw new Error('A refund row was not written');
  return rows.sort((a, b) => a.seq - b.seq);
}

export interface TicketToVoid {
  ticketId: string;
  /** The refund that pays this ticket back, or null for a ticket nobody paid for. */
  refundId: string | null;
}

interface VoidedGroup {
  refund_id: string | null;
  tickets: number;
  amount_cents: number;
}

/**
 * Makes the given tickets void, each pointing at its refund. This is the
 * one statement that pays a ticket back, and it changes a ticket only while
 * it is not void. The caller has locked the rows and read their prices; the
 * result is checked against that: every ticket must have changed, and the
 * prices of the tickets of each refund must add up to that refund's amount.
 * Anything else throws, which rolls the whole transaction back.
 */
export async function voidTickets(
  tx: Tx,
  tickets: readonly TicketToVoid[],
  refunds: readonly Pick<NewRefund, 'id' | 'amountCents'>[],
): Promise<void> {
  if (tickets.length === 0) return;
  const voided = await tx.rows<VoidedGroup>(
    `WITH voided AS (
       UPDATE tickets t
          SET status = 'void', voided_at = statement_timestamp(), refund_id = v.refund_id
         FROM unnest($1::uuid[], $2::uuid[]) AS v (ticket_id, refund_id)
        WHERE t.id = v.ticket_id AND t.status <> 'void'
       RETURNING t.refund_id, t.price_cents
     )
     SELECT refund_id, COUNT(*)::int AS tickets, SUM(price_cents)::bigint AS amount_cents
       FROM voided
      GROUP BY refund_id`,
    [tickets.map((ticket) => ticket.ticketId), tickets.map((ticket) => ticket.refundId)],
  );
  let changed = 0;
  const paidBack = new Map<string, number>();
  for (const group of voided) {
    changed += group.tickets;
    if (group.refund_id !== null) paidBack.set(group.refund_id, group.amount_cents);
  }
  if (changed !== tickets.length) throw new Error('A ticket that was to be voided had already changed');
  for (const refund of refunds) {
    if (paidBack.get(refund.id) !== refund.amountCents) {
      throw new Error('The voided tickets do not add up to their refund');
    }
  }
  if (paidBack.size !== refunds.length) throw new Error('A ticket was voided under a refund that was not expected');
}

/** Writes the one `refund` ledger entry of each refund row, for the row's amount (D32, D33). */
export async function writeRefundEntries(tx: Tx, refundIds: readonly string[]): Promise<void> {
  if (refundIds.length === 0) return;
  const written = await tx.query(
    `INSERT INTO ledger_entries (org_id, order_id, refund_id, type, amount_cents)
     SELECT r.org_id, r.order_id, r.id, 'refund', r.amount_cents
       FROM refunds r
      WHERE r.id = ANY ($1::uuid[])
      ORDER BY r.seq`,
    [refundIds],
  );
  if (written.rowCount !== refundIds.length) throw new Error('A refund ledger entry was not written');
}

/** Units per ticket type, in ascending ticket type id: the order stock rows are locked and changed in. */
export function unitsByTicketType(ticketTypeIds: readonly string[]): { ticketTypeId: string; units: number }[] {
  const units = new Map<string, number>();
  for (const id of ticketTypeIds) units.set(id, (units.get(id) ?? 0) + 1);
  return [...units.entries()]
    .map(([ticketTypeId, count]) => ({ ticketTypeId, units: count }))
    .sort((a, b) => (a.ticketTypeId < b.ticketTypeId ? -1 : 1));
}
