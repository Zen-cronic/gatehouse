import { db } from '../../db/pool';
import { DurabilityNotConfirmed } from '../../db/transaction';
import { withTransaction } from '../../db/tx';
import type { AuthUser } from '../../http/auth';
import { badRequest, conflict, notFound, serviceUnavailable, validationError } from '../../http/errors';
import { v } from '../../http/validate';
import { serializeOrder, serializeTicket } from '../../shared/serializers';
import {
  checkRedeemable,
  discountRuleOf,
  invalidPromoCode,
  lockPromoCode,
  normalisePromoCode,
  PromoNeedsEveryLock,
  recordRedemption,
  usablePromoCode,
} from '../promo/redeem';
import { orderSeatLabels, readSeatRequest } from '../seats/labels';
import { seatsOfLine } from '../seats/store';
import { orderCreationCommit } from './commit';
import { releaseLapsedHolds } from './holds';
import { claimIdempotencyKey, requestFingerprint, storeIdempotentResponse } from './idempotency';
import { clockAfterLocks, lockEvent, lockEventTicketTypes, lockTicketTypes, salesOpen } from './locks';
import { placeOrder } from './place';
import { promoteWaitlist } from './promoter';

// Order creation: POST /api/events/{eventId}/orders.

/**
 * No real limit on lines: the request body limit (1 MiB) allows fewer than
 * this. Lines for the same ticket type are merged, so however an order is
 * split into lines it is checked as the same order.
 */
const MAX_LINES = 20_000;

/**
 * The most tickets one order may hold, over all its lines. It bounds what
 * one request can write and what its response (and a stored replay) can
 * weigh: 10,000 ticket rows and about 4 MB. Ten ticket types at the highest
 * `max_per_order` still fit.
 */
export const MAX_TICKETS_PER_ORDER = 10_000;

export const createOrderBody = v.object({
  items: v.array(
    v.object({
      ticket_type_id: v.uuid(),
      // Any positive whole number is well-formed, however large; it is capped
      // so sums stay exact. The limit is the ticket type's max_per_order,
      // checked on the merged quantity.
      // A line for a seated ticket type names `seats` instead (Addendum B).
      quantity: v.optional(
        v.custom((value, reject) => {
          if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) reject('must be a whole number of at least 1');
          return Math.min(value as number, Number.MAX_SAFE_INTEGER);
        }),
      ),
      seats: v.optional(orderSeatLabels),
    }),
    { min: 1, max: MAX_LINES },
  ),
  // Addendum B: one promo code per order. Any string is taken here; one
  // that is not a code of this event is 400 `invalid_promo_code` later.
  promo_code: v.optional(
    v.custom<string>((value, reject) => (typeof value === 'string' ? value : reject('must be a string'))),
  ),
});

export interface CreateOrderInput {
  /** Each item has either `quantity` or `seats` (seat keys); `readSeatRequest` checks it. */
  items: { ticket_type_id: string; quantity?: number; seats?: string[] }[];
  promo_code?: string;
}

export interface MergedLine {
  ticket_type_id: string;
  quantity: number;
}

/**
 * Lines for the same ticket type added together, in ascending ticket type
 * id. This is the form an order is checked, fingerprinted and stored in, so
 * line order and how lines are split never make two requests different.
 */
export function mergeLines(items: readonly MergedLine[]): MergedLine[] {
  const totals = new Map<string, number>();
  for (const item of items) {
    // Capped so the sum stays a whole number; anything near the cap is far above every max_per_order.
    const sum = (totals.get(item.ticket_type_id) ?? 0) + item.quantity;
    totals.set(item.ticket_type_id, Math.min(sum, Number.MAX_SAFE_INTEGER));
  }
  return [...totals.entries()]
    .map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity }))
    .sort((a, b) => (a.ticket_type_id < b.ticket_type_id ? -1 : 1));
}

export interface CreateOrderResult {
  status: number;
  body: unknown;
}


/** Thrown inside the transaction to start again with every ticket type of the event locked. */
class NeedsEveryLock extends Error {
  constructor() {
    super('Every ticket type of the event must be locked');
  }
}

/**
 * True when the caller has a stored response for this key from an order on
 * this event. It lets a replay through for an event that has been cancelled
 * since; every other order request there is a 404.
 */
export async function hasStoredOrder(userId: string, key: string | null, eventId: string): Promise<boolean> {
  if (key === null) return false;
  const row = await db.maybeOne(
    `SELECT 1
       FROM idempotency_keys k
       JOIN orders o ON o.id = k.resource_id
      WHERE k.user_id = $1 AND k.operation = 'order' AND k.key = $2
        AND k.response_status IS NOT NULL AND o.event_id = $3`,
    [userId, key, eventId],
  );
  return row !== null;
}

/**
 * Creates an order in one transaction. In order (D1, D25):
 *
 *   1. the idempotency key is claimed; the same request seen before is
 *      answered with its stored response, whatever has happened since
 *   2. the event is locked (shared) and must still be published: 404
 *   3. the ticket types are locked in ascending id; one that is not part of
 *      the event is 400 `validation_error`, and so is a seat that is not
 *      part of its ticket type; more than `max_per_order` is 400
 *      `max_per_order_exceeded`, more than `MAX_TICKETS_PER_ORDER` tickets
 *      in all is 400 `validation_error`
 *   4. a key that was used for a different request: 409 `idempotency_conflict`
 *   5. outside the sales window, by the clock read once the locks are held:
 *      409 `sales_closed`
 *   6. lapsed holds on these ticket types are released and anyone waiting
 *      for them is served first; then every line is reserved or the whole
 *      order fails with 409 `sold_out` (409 `seat_unavailable` for a line of
 *      seats: its seat rows are locked in seat order and must all be free)
 *   7. the order and the stored response are written, the transaction
 *      commits, and the answer waits until that commit is on disk
 *
 * Any failure rolls the whole transaction back, the key included, so a
 * failed request does not use up its key.
 */
export async function createOrder(
  buyer: AuthUser,
  eventId: string,
  idempotencyKey: string,
  input: CreateOrderInput,
): Promise<CreateOrderResult> {
  // A line of seats counts its seats; the seats themselves are kept beside
  // the merged line, sorted, so their order never makes a request different.
  const seatRequest = await (async () => {
    try {
      return readSeatRequest(input.items);
    } catch (err) {
      // H2: once the event is no longer published, every request but an
      // exact repeat of the one that made an order is a 404, whatever is
      // wrong with its body. A body that names its seats badly is not that repeat.
      const live = await db.maybeOne(`SELECT 1 FROM events WHERE id = $1 AND status = 'published'`, [eventId]);
      if (!live) throw notFound();
      throw err;
    }
  })();
  const lines = mergeLines(seatRequest.items).map((line) => {
    const seats = seatRequest.seatsOf(line.ticket_type_id);
    return seats ? { ...line, seats } : line;
  });
  const scope = { userId: buyer.id, operation: 'order' as const, key: idempotencyKey };
  // The promo code is part of the request: the same key with another code,
  // or with a code where there was none, is a different request. Without a
  // code the fingerprint is what it was before promo codes existed.
  const promoCode = input.promo_code === undefined ? undefined : normalisePromoCode(input.promo_code);
  const fingerprint = requestFingerprint(`POST /api/events/${eventId}/orders`, {
    ...input,
    items: lines,
    promo_code: promoCode,
  });
  const wanted = lines.map((line) => line.ticket_type_id);

  // The first try locks the ordered ticket types only. If a lapsed order
  // holds one of them together with a ticket type that is not locked, the
  // transaction starts again with every ticket type of the event locked,
  // and then nothing can be out of reach.
  let lockAll = false;
  for (;;) {
    try {
      return await withTransaction(async (tx): Promise<CreateOrderResult> => {
        const claim = await claimIdempotencyKey(tx, { ...scope, fingerprint });
        if (claim.kind === 'replay') return { status: claim.status, body: claim.body };

        const event = await lockEvent(tx, eventId);
        if (!event || event.status !== 'published') throw notFound();

        // Only ticket types of this event are locked, whatever ids the body names.
        const locked = lockAll ? await lockEventTicketTypes(tx, eventId) : await lockTicketTypes(tx, wanted, eventId);
        const byId = new Map(locked.map((row) => [row.id, row]));
        const orderLines = [];
        for (const line of lines) {
          const ticketType = byId.get(line.ticket_type_id);
          if (!ticketType) throw validationError('items names a ticket type that is not part of this event');
          // Undefined for an unseated ticket type. A seated one is bought by
          // seat; quantity for it, seats for an unseated one and an unknown
          // label are 400 `validation_error`.
          const seats = await seatsOfLine(tx, ticketType, 'seats' in line ? line.seats : undefined);
          orderLines.push({ ticketType, quantity: line.quantity, seats });
        }
        for (const line of orderLines) {
          if (line.quantity > line.ticketType.max_per_order) {
            throw badRequest('max_per_order_exceeded', 'The quantity for a ticket type is above its max_per_order');
          }
        }
        // Every quantity is within its max_per_order (at most 1,000) here, so the sum is exact.
        const units = orderLines.reduce((sum, line) => sum + line.quantity, 0);
        if (units > MAX_TICKETS_PER_ORDER) {
          throw validationError(`items asks for more than ${MAX_TICKETS_PER_ORDER} tickets in one order`);
        }
        // The promo code, with the other 400s (B4). Its row is locked here,
        // after the ticket types and before any order row, and stays locked
        // until this transaction ends (see src/modules/promo/redeem.ts).
        const promo =
          promoCode === undefined
            ? null
            : usablePromoCode(await lockPromoCode(tx, eventId, promoCode), wanted);
        if (claim.kind === 'conflict') {
          throw conflict('idempotency_conflict', 'This Idempotency-Key was used for a different request');
        }
        const now = await clockAfterLocks(tx);
        for (const line of orderLines) {
          if (!salesOpen(line.ticketType, event, now)) {
            throw conflict('sales_closed', 'Sales are not open for a ticket type in this order');
          }
        }

        const lapsed = await releaseLapsedHolds(tx, locked.map((row) => row.id), { locked: true });
        if (lapsed.unlockedTicketTypeIds.length > 0) throw new NeedsEveryLock();
        // B4: already used, then exhausted, both before any stock is taken.
        if (promo) await checkRedeemable(tx, promo, buyer.id, locked.map((row) => row.id));
        // Free units belong to the waitlist first (D34). A release serves it
        // at once; this covers the rare unit that was released when nobody
        // could be promoted (after the event's start, before an edit moved
        // the start), so a walk-in never takes a unit owed to someone
        // waiting. If the order then fails, this is rolled back with it and
        // the catch-up loop (serveWaitlists) makes the same promotion.
        for (const line of orderLines) {
          await promoteWaitlist(tx, line.ticketType.id);
        }

        // The discount is worked out by the pricing function alone; the code only names the rule.
        const placed = await placeOrder(tx, {
          buyer,
          event,
          lines: orderLines,
          source: 'checkout',
          discount: promo ? discountRuleOf(promo) : null,
        });
        // The code was checked against the order's ticket types above; the pricing function must agree.
        if (promo && !placed.discountApplied) throw invalidPromoCode();
        // The redemption counts from the moment the order exists.
        if (promo) await recordRedemption(tx, promo, placed.order.id, buyer.id);
        const body = {
          order: serializeOrder(placed.order, new Date()),
          tickets: placed.tickets.map(serializeTicket),
        };
        await storeIdempotentResponse(tx, scope, 201, body, placed.order.id);
        return { status: 201, body };
      }, orderCreationCommit(scope));
    } catch (err) {
      // The order was committed with its key, but the database could not
      // confirm it is on disk after several tries, or it came back from a
      // crash without the order. Not a failure and not a success: 503. If
      // the order is there, the same request with the same key returns the
      // stored 201; if it was lost, the key was lost with it and the same
      // request creates the order (E11).
      if (err instanceof DurabilityNotConfirmed) throw serviceUnavailable();
      if (!(err instanceof NeedsEveryLock || err instanceof PromoNeedsEveryLock) || lockAll) throw err;
      lockAll = true;
    }
  }
}
