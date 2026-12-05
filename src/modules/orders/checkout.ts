import { withTransaction } from '../../db/tx';
import type { AuthUser } from '../../http/auth';
import { badRequest, conflict, notFound, validationError } from '../../http/errors';
import { v } from '../../http/validate';
import { serializeOrder, serializeTicket } from '../../shared/serializers';
import { releaseLapsedHolds } from './holds';
import { claimIdempotencyKey, requestFingerprint, storeIdempotentResponse } from './idempotency';
import { lockEvent, lockTicketTypes, salesOpen } from './locks';
import { placeOrder } from './place';

// Order creation: POST /api/events/{eventId}/orders.

/** The most lines one request may carry. Lines for the same ticket type are merged. */
const MAX_LINES = 100;

export const createOrderBody = v.object({
  items: v.array(
    v.object({
      ticket_type_id: v.uuid(),
      // The real upper limit is the ticket type's max_per_order, checked below.
      quantity: v.int({ min: 1, max: 1_000_000 }),
    }),
    { min: 1, max: MAX_LINES },
  ),
});

export interface CreateOrderInput {
  items: { ticket_type_id: string; quantity: number }[];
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
    totals.set(item.ticket_type_id, (totals.get(item.ticket_type_id) ?? 0) + item.quantity);
  }
  return [...totals.entries()]
    .map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity }))
    .sort((a, b) => (a.ticket_type_id < b.ticket_type_id ? -1 : 1));
}

export interface CreateOrderResult {
  status: number;
  body: unknown;
}

/** Thrown inside the transaction to start again with more ticket types locked. */
class NeedsMoreLocks extends Error {
  constructor(readonly ticketTypeIds: string[]) {
    super('More ticket types must be locked');
  }
}

const LOCK_ROUNDS = 3;

/**
 * Creates an order in one transaction. In order (D1, D25):
 *
 *   1. the idempotency key is claimed; the same request seen before is
 *      answered with its stored response, whatever has happened since
 *   2. the event is locked (shared) and must still be published: 404
 *   3. the ticket types are locked in ascending id; one that is not part of
 *      the event is 400 `validation_error`, more than `max_per_order` is 400
 *      `max_per_order_exceeded`
 *   4. a key that was used for a different request: 409 `idempotency_conflict`
 *   5. outside the sales window: 409 `sales_closed`
 *   6. lapsed holds on these ticket types are released, then every line is
 *      reserved or the whole order fails with 409 `sold_out`
 *   7. the order and the stored response are written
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
  const lines = mergeLines(input.items);
  const scope = { userId: buyer.id, operation: 'order' as const, key: idempotencyKey };
  const fingerprint = requestFingerprint(`POST /api/events/${eventId}/orders`, { ...input, items: lines });
  const wanted = lines.map((line) => line.ticket_type_id);

  let extraLocks: string[] = [];
  for (let round = 1; ; round += 1) {
    try {
      return await withTransaction(async (tx): Promise<CreateOrderResult> => {
        const claim = await claimIdempotencyKey(tx, { ...scope, fingerprint });
        if (claim.kind === 'replay') return { status: claim.status, body: claim.body };

        const event = await lockEvent(tx, eventId);
        if (!event || event.status !== 'published') throw notFound();

        // Only ticket types of this event are locked, whatever ids the body names.
        const locked = await lockTicketTypes(tx, [...wanted, ...extraLocks], eventId);
        const byId = new Map(locked.map((row) => [row.id, row]));
        const orderLines = lines.map((line) => {
          const ticketType = byId.get(line.ticket_type_id);
          if (!ticketType) throw validationError('items names a ticket type that is not part of this event');
          return { ticketType, quantity: line.quantity };
        });
        for (const line of orderLines) {
          if (line.quantity > line.ticketType.max_per_order) {
            throw badRequest('max_per_order_exceeded', 'The quantity for a ticket type is above its max_per_order');
          }
        }
        if (claim.kind === 'conflict') {
          throw conflict('idempotency_conflict', 'This Idempotency-Key was used for a different request');
        }
        for (const line of orderLines) {
          if (!salesOpen(line.ticketType, event, event.now)) {
            throw conflict('sales_closed', 'Sales are not open for a ticket type in this order');
          }
        }

        const lapsed = await releaseLapsedHolds(tx, locked.map((row) => row.id), { locked: true });
        if (lapsed.unlockedTicketTypeIds.length > 0 && round < LOCK_ROUNDS) {
          throw new NeedsMoreLocks(lapsed.unlockedTicketTypeIds);
        }

        const placed = await placeOrder(tx, { buyer, event, lines: orderLines, source: 'checkout' });
        const now = new Date();
        const body = {
          order: serializeOrder(placed.order, now),
          tickets: placed.tickets.map(serializeTicket),
        };
        await storeIdempotentResponse(tx, scope, 201, body, placed.order.id);
        return { status: 201, body };
      });
    } catch (err) {
      if (!(err instanceof NeedsMoreLocks)) throw err;
      extraLocks = [...new Set([...extraLocks, ...err.ticketTypeIds])];
    }
  }
}
