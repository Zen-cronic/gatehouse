import type { Tx } from '../../db/pool';
import { badRequest, conflict } from '../../http/errors';
import type { AppError } from '../../http/errors';
import { expireLockedOrder } from '../orders/holds';
import { readOrderLines } from '../orders/locks';
import type { DiscountRule } from '../orders/pricing';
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
// all: an order that uses the code, and a PATCH of the code (which takes
// the event and, when it sets a maximum, the ticket types first, in the
// same order as an order, and never an order row after the code). Releasing a redemption (an order expiring or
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

/** True from `starts_at` (inclusive) to `ends_at` (exclusive). */
function inWindow(code: Pick<PromoCodeRow, 'starts_at' | 'ends_at'>, now: Date): boolean {
  const at = now.getTime();
  if (code.starts_at && at < code.starts_at.getTime()) return false;
  if (code.ends_at && at >= code.ends_at.getTime()) return false;
  return true;
}

/** A code whose row this transaction has locked. */
export interface LockedPromoCode extends PromoCodeRow {
  /** The database clock when the lock was asked for, which is after the ticket type locks were taken. */
  now: Date;
}

/**
 * Finds the event's code and locks its row until the transaction ends.
 * Returns null when the event has no such code; a string that cannot be a
 * code names none. Call it after the ticket type locks and before any
 * order row is locked.
 */
export async function lockPromoCode(tx: Tx, eventId: string, raw: string): Promise<LockedPromoCode | null> {
  if (!PROMO_CODE_PATTERN.test(raw)) return null;
  return tx.maybeOne<LockedPromoCode>(
    `SELECT ${PROMO_COLUMNS}, statement_timestamp() AS now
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
 */
export function usablePromoCode(code: LockedPromoCode | null, ticketTypeIds: readonly string[]): LockedPromoCode {
  if (!code || !code.active || !inWindow(code, code.now)) throw invalidPromoCode();
  const covered = code.ticket_type_ids;
  if (covered.length > 0 && !ticketTypeIds.some((id) => covered.includes(id))) throw invalidPromoCode();
  return code;
}

/**
 * The code as the rule the pricing function takes. The discount on each
 * ticket is computed there and nowhere else: `floor(price × value / 100)`
 * for `percent`, `min(value, price)` for `amount`, on covered ticket types
 * only, and never on a fee.
 */
export function discountRuleOf(code: PromoCodeRow): DiscountRule {
  return { type: code.discount_type, value: code.discount_value, ticketTypeIds: code.ticket_type_ids };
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
  const held = new Set(lockedTicketTypeIds);
  const limited = code.max_redemptions !== null;
  // One statement, run after the code's lock is held: the lapsed orders that
  // still hold a redemption (found from the index on this event's pending
  // orders by hold end, so lapsed orders of other events are never read),
  // whether this user has a live redemption, and the live count.
  const read = () =>
    tx.one<{ lapsed: string[]; used: boolean; live: number; now: Date }>(
      `WITH lapsed AS MATERIALIZED (
         SELECT id, seq
           FROM orders
          WHERE event_id = $4 AND status = 'pending' AND expires_at <= statement_timestamp()
       )
       SELECT ARRAY(
                SELECT l.id
                  FROM lapsed l
                  JOIN promo_redemptions r ON r.order_id = l.id
                 WHERE r.promo_code_id = $1 AND r.released_at IS NULL
                 ORDER BY l.seq
              ) AS lapsed,
              EXISTS (
                SELECT 1 FROM promo_redemptions
                 WHERE promo_code_id = $1 AND user_id = $2 AND released_at IS NULL
              ) AS used,
              CASE WHEN $3
                   THEN (SELECT count(*)::int FROM promo_redemptions WHERE promo_code_id = $1 AND released_at IS NULL)
                   ELSE 0 END AS live,
              statement_timestamp() AS now`,
      [code.id, userId, limited, code.event_id],
    );
  let state = await read();
  // Nearly always nothing has lapsed. When something has, it is expired
  // here and the three answers are read again.
  for (let pass = 0; pass < 3 && state.lapsed.length > 0; pass += 1) {
    for (const orderId of state.lapsed) {
      const lines = await readOrderLines(tx, orderId);
      if (lines.some((line) => !held.has(line.ticket_type_id))) throw new PromoNeedsEveryLock();
      await expireLockedOrder(tx, orderId, lines);
    }
    state = await read();
  }
  // The window is checked again at the moment the places are counted: a
  // place freed by a hold that lapsed after the window closed must not be
  // taken on the strength of a window that was open a moment earlier. So
  // the code is in its window and has a free place at one and the same
  // instant.
  if (!inWindow(code, state.now)) throw invalidPromoCode();
  if (state.used) throw conflict('promo_code_already_used', 'You have already used this promo code');
  if (code.max_redemptions !== null && state.live >= code.max_redemptions) throw exhausted();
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
