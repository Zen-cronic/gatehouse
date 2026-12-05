import type { Tx } from '../../db/pool';
import { badRequest, conflict } from '../../http/errors';
import type { AppError } from '../../http/errors';
import { expireLockedOrder } from '../orders/holds';
import { readOrderLines } from '../orders/locks';
import { PROMO_CODE_PATTERN, PROMO_COLUMNS } from './codes';
import type { PromoCodeRow } from './codes';

// Using a promo code on an order (Addendum B, part 1). Order creation calls
// these in its own transaction, in this order:
//
//   lockPromoCode        the code's row lock, right after the ticket type locks
//   usablePromoCode      the four `invalid_promo_code` cases (400)
//   checkRedeemable      `promo_code_already_used`, then `promo_code_exhausted` (409)
//   recordRedemption     the redemption row, once the order exists
//
// Where the code's row lock sits in the lock order (src/modules/orders/locks.ts):
// after the event and the ticket type rows, before any order row. A
// transaction locks at most one code row, and only two things lock one at
// all: an order that uses the code, and a PATCH of the code (which holds no
// ticket type or order lock). Releasing a redemption (an order expiring or
// being cancelled, the sweeper, an event cancellation) changes only the
// redemption row of an order whose row lock it already holds and never
// touches the code row, so nothing that holds an order or a ticket type
// ever waits for a code. That is why the code lock cannot be part of a
// cycle with the event queue, the ticket type locks or the sweeper.
//
// The two guarantees:
//
//   never more than max_redemptions   every redemption is inserted by a
//       transaction that holds the code's row lock, so they are made one
//       after the other; each counts the live rows in a statement that runs
//       after the lock is held (never a count read earlier), and the insert
//       itself is refused by the same count
//   once per user                     the same lock, and under it the unique
//       index `promo_redemptions_one_live_per_user`

/** One message for every reason a code cannot be used, so the reasons cannot be told apart. */
export function invalidPromoCode(): AppError {
  return badRequest('invalid_promo_code', 'The promo code is not valid for this order');
}

/** The form of a code that requests are compared in: codes match without regard to case (B10). */
export function normalisePromoCode(raw: string): string {
  return PROMO_CODE_PATTERN.test(raw) ? raw.toUpperCase() : raw;
}

/**
 * Finds the event's code and locks its row until the transaction ends.
 * Returns null when the event has no such code; a string that cannot be a
 * code names none. Call it after the ticket type locks and before any
 * order row is locked.
 */
export async function lockPromoCode(tx: Tx, eventId: string, raw: string): Promise<PromoCodeRow | null> {
  if (!PROMO_CODE_PATTERN.test(raw)) return null;
  return tx.maybeOne<PromoCodeRow>(
    `SELECT ${PROMO_COLUMNS}
       FROM promo_codes c
      WHERE c.event_id = $1 AND c.code = $2
        FOR UPDATE`,
    [eventId, raw.toUpperCase()],
  );
}

/**
 * The four cases of 400 `invalid_promo_code`: no such code for this event,
 * inactive, outside its window (from `starts_at`, inclusive, to `ends_at`,
 * exclusive, like a sales window), or covering no ticket type of the order.
 * `now` is the database clock read after the code's lock was taken.
 */
export function usablePromoCode(code: PromoCodeRow | null, ticketTypeIds: readonly string[], now: Date): PromoCodeRow {
  if (!code || !code.active) throw invalidPromoCode();
  const at = now.getTime();
  if (code.starts_at && at < code.starts_at.getTime()) throw invalidPromoCode();
  if (code.ends_at && at >= code.ends_at.getTime()) throw invalidPromoCode();
  const covered = code.ticket_type_ids;
  if (covered.length > 0 && !ticketTypeIds.some((id) => covered.includes(id))) throw invalidPromoCode();
  return code;
}

/** Thrown when a lapsed order that uses the code holds a ticket type the caller has not locked. */
export class PromoNeedsEveryLock extends Error {
  constructor() {
    super('Every ticket type of the event must be locked to release a lapsed redemption');
  }
}

/**
 * The 409 checks, under the code's row lock (B4: already used, then
 * exhausted, both before stock).
 *
 * First, pending orders that use the code and whose hold has lapsed are
 * expired here, in this transaction, with their stock (D29: they are
 * expired for every request from that moment), so their redemptions are
 * released before anything is counted. `lockedTicketTypeIds` are the ticket
 * types the caller holds; when a lapsed order holds another one, this
 * throws `PromoNeedsEveryLock` and the caller starts again with every
 * ticket type of the event locked.
 */
export async function checkRedeemable(
  tx: Tx,
  code: PromoCodeRow,
  userId: string,
  lockedTicketTypeIds: readonly string[],
): Promise<void> {
  const lapsed = await tx.rows<{ order_id: string }>(
    `SELECT r.order_id
       FROM promo_redemptions r
       JOIN orders o ON o.id = r.order_id
      WHERE r.promo_code_id = $1 AND r.released_at IS NULL
        AND o.status = 'pending' AND o.expires_at <= statement_timestamp()
      ORDER BY o.seq`,
    [code.id],
  );
  const held = new Set(lockedTicketTypeIds);
  for (const { order_id } of lapsed) {
    const lines = await readOrderLines(tx, order_id);
    if (lines.some((line) => !held.has(line.ticket_type_id))) throw new PromoNeedsEveryLock();
    await expireLockedOrder(tx, order_id, lines);
  }

  const used = await tx.maybeOne(
    'SELECT 1 FROM promo_redemptions WHERE promo_code_id = $1 AND user_id = $2 AND released_at IS NULL',
    [code.id, userId],
  );
  if (used) throw conflict('promo_code_already_used', 'You have already used this promo code');

  if (code.max_redemptions !== null) {
    const { live } = await tx.one<{ live: number }>(
      'SELECT count(*)::int AS live FROM promo_redemptions WHERE promo_code_id = $1 AND released_at IS NULL',
      [code.id],
    );
    if (live >= code.max_redemptions) throw exhausted();
  }
}

function exhausted(): AppError {
  return conflict('promo_code_exhausted', 'This promo code has been used the maximum number of times');
}

/**
 * Records the order's redemption. The caller holds the code's row lock and
 * has passed `checkRedeemable` in this transaction. The statement checks
 * the maximum again against the rows as they are now, so a redemption above
 * `max_redemptions` cannot be written whatever ran before it.
 */
export async function recordRedemption(tx: Tx, code: PromoCodeRow, orderId: string, userId: string): Promise<void> {
  const inserted = await tx.query(
    `INSERT INTO promo_redemptions (order_id, promo_code_id, user_id)
     SELECT $1, c.id, $3
       FROM promo_codes c
      WHERE c.id = $2
        AND (c.max_redemptions IS NULL
             OR (SELECT count(*) FROM promo_redemptions r WHERE r.promo_code_id = c.id AND r.released_at IS NULL)
                < c.max_redemptions)`,
    [orderId, code.id, userId],
  );
  if (inserted.rowCount !== 1) throw exhausted();
}
