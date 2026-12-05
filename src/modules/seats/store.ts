import type { Tx } from '../../db/pool';
import { validationError } from '../../http/errors';
import type { TicketTypeRow } from '../../shared/rows';

// Seat rows and what happens to them. A seat row is the seat's one holder
// slot (see migration 0720): `available`, `held` by a pending order, or
// `sold` to a live ticket.
//
// Locks. A seat row is read for update or written only by a transaction
// that already holds the row lock of the seat's ticket type (the stock
// seam's lock, taken in ascending ticket type id). So two transactions never
// wait on each other for a seat, and orders for the same ticket type run one
// after the other. Within a statement the rows are still locked in one fixed
// order, ascending `position`, and ticket types are worked in ascending id.
//
// Counters. `held` and `sold` on the ticket type stay the source of
// `remaining`, for seated types as for unseated ones. Every function here
// that changes seat rows is called in the transaction that changes the
// counters by the same number, and checks that number: a difference throws
// and rolls the whole transaction back, so the two can never be committed
// apart.

/** A seat as the order flow carries it. */
export interface SeatRef {
  id: string;
  /** The label as created. */
  label: string;
  position: number;
}

/** Writes the seats of a new seated ticket type, in the order given. */
export async function createSeats(tx: Tx, ticketTypeId: string, labels: readonly string[]): Promise<void> {
  const written = await tx.query(
    `INSERT INTO seats (ticket_type_id, position, label, label_key)
     SELECT $1, s.n, s.label, lower(s.label)
       FROM unnest($2::text[]) WITH ORDINALITY AS s (label, n)`,
    [ticketTypeId, labels],
  );
  if (written.rowCount !== labels.length) throw new Error('A seat was not written');
}

/**
 * The seats an order line is for. A seated ticket type is bought by seat and
 * an unseated one by quantity; the other way round, and a label that is not
 * a seat of the ticket type, are 400 `validation_error`. Returns undefined
 * for an unseated line, without reading anything. Takes no lock: seats never
 * change after their ticket type is created.
 */
export async function seatsOfLine(
  tx: Tx,
  ticketType: Pick<TicketTypeRow, 'id' | 'seated'>,
  keys: readonly string[] | undefined,
): Promise<SeatRef[] | undefined> {
  if (!ticketType.seated) {
    if (keys !== undefined) throw validationError('items names seats for a ticket type that has none');
    return undefined;
  }
  if (keys === undefined) throw validationError('items must name the seats of a seated ticket type');
  const seats = await tx.rows<SeatRef>(
    `SELECT id, label, position
       FROM seats
      WHERE ticket_type_id = $1 AND label_key = ANY ($2::text[])
      ORDER BY position`,
    [ticketType.id, keys],
  );
  if (seats.length !== keys.length) throw validationError('items names a seat that is not part of its ticket type');
  return seats;
}

/**
 * Locks the seats, in ascending position, and says whether every one of
 * them is available. The caller holds the ticket type's row lock and has
 * released the lapsed holds, so "available" is true at this moment and stays
 * true until the transaction ends.
 */
export async function claimSeats(tx: Tx, ticketTypeId: string, seats: readonly SeatRef[]): Promise<boolean> {
  const rows = await tx.rows<{ status: string }>(
    `SELECT status
       FROM seats
      WHERE ticket_type_id = $1 AND id = ANY ($2::uuid[])
      ORDER BY position
        FOR UPDATE`,
    [ticketTypeId, seats.map((seat) => seat.id)],
  );
  return rows.length === seats.length && rows.every((row) => row.status === 'available');
}

/**
 * Gives claimed seats to an order: each becomes `held` by it, and the order
 * line keeps the list. The counters were raised by `reserveStock` for the
 * same number of units.
 */
export async function holdSeats(tx: Tx, orderId: string, ticketTypeId: string, seats: readonly SeatRef[]): Promise<void> {
  const ids = seats.map((seat) => seat.id);
  const held = await tx.query(
    `UPDATE seats
        SET status = 'held', order_id = $1
      WHERE ticket_type_id = $2 AND id = ANY ($3::uuid[]) AND status = 'available'`,
    [orderId, ticketTypeId, ids],
  );
  if (held.rowCount !== seats.length) throw new Error('A seat that was claimed could not be held');
  await tx.query(
    `INSERT INTO order_seats (order_id, ticket_type_id, seat_id)
     SELECT $1, $2, s.id FROM unnest($3::uuid[]) AS s (id)`,
    [orderId, ticketTypeId, ids],
  );
}

/** The seats of an order's lines, by ticket type, each list in ascending position. */
export async function seatsOfOrder(tx: Tx, orderId: string): Promise<Map<string, SeatRef[]>> {
  const rows = await tx.rows<SeatRef & { ticket_type_id: string }>(
    `SELECT os.ticket_type_id, s.id, s.label, s.position
       FROM order_seats os
       JOIN seats s ON s.id = os.seat_id
      WHERE os.order_id = $1
      ORDER BY os.ticket_type_id, s.position`,
    [orderId],
  );
  const byType = new Map<string, SeatRef[]>();
  for (const row of rows) {
    const list = byType.get(row.ticket_type_id);
    const seat = { id: row.id, label: row.label, position: row.position };
    if (list) list.push(seat);
    else byType.set(row.ticket_type_id, [seat]);
  }
  return byType;
}

/**
 * Turns the seats an order holds into sold seats, each pointing at the
 * ticket that was just issued for it. `tickets` is how many seated tickets
 * the order got; anything else throws.
 */
export async function sellSeatsOfOrder(tx: Tx, orderId: string, tickets: number): Promise<void> {
  const sold = await tx.query(
    `UPDATE seats s
        SET status = 'sold', ticket_id = t.id
       FROM tickets t
      WHERE t.order_id = $1 AND t.seat_id = s.id AND t.status <> 'void'
        AND s.order_id = $1 AND s.status = 'held'`,
    [orderId],
  );
  if (sold.rowCount !== tickets) throw new Error('The seats of an order do not match its tickets');
}

/**
 * Gives seats of a ticket type back, for the stock seam (`releaseStock`).
 * Which seats is read from the state the caller has just written, so every
 * release path (cancel, expiry, refund, event cancellation) is covered
 * without naming seats:
 *   from 'held'  seats whose order is no longer pending
 *   from 'sold'  seats whose ticket is void
 * The seam lowered the counter by `units`; the number of seats freed must be
 * the same.
 */
export async function freeSeats(tx: Tx, ticketTypeId: string, from: 'held' | 'sold', units: number): Promise<void> {
  const gone =
    from === 'held'
      ? `NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = s.order_id AND o.status = 'pending')`
      : `EXISTS (SELECT 1 FROM tickets t WHERE t.id = s.ticket_id AND t.status = 'void')`;
  const freed = await tx.query(
    `UPDATE seats s
        SET status = 'available', order_id = NULL, ticket_id = NULL
      WHERE s.ticket_type_id = $1 AND s.status = $2 AND ${gone}`,
    [ticketTypeId, from],
  );
  if (freed.rowCount !== units) throw new Error('The seats given back do not match the stock given back');
}

/**
 * The seat a waitlist promotion gets: the available seat with the lowest
 * position, locked. Null when none is free.
 */
export async function nextFreeSeat(tx: Tx, ticketTypeId: string): Promise<SeatRef | null> {
  return tx.maybeOne<SeatRef>(
    `SELECT id, label, position
       FROM seats
      WHERE ticket_type_id = $1 AND status = 'available'
      ORDER BY position
      LIMIT 1
        FOR UPDATE`,
    [ticketTypeId],
  );
}
