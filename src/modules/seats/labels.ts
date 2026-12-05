import { validationError } from '../../http/errors';
import { v } from '../../http/validate';

// Seat labels (Addendum B, part 3). A label is 1 to 10 ASCII letters, digits
// and hyphens. Two labels are the same seat when they are equal without
// regard to case; the key is the label in lower case, which is exact for
// ASCII. Responses always use the label as it was created.

/** The most seats one ticket type can have. */
export const MAX_SEATS = 5_000;

const LABEL_PATTERN = /^[A-Za-z0-9-]{1,10}$/;
const LABEL_RULE = 'must be seat labels of 1 to 10 letters, digits and hyphens';

/** The form a label is compared in. */
export function seatKey(label: string): string {
  return label.toLowerCase();
}

function labelList(value: unknown, reject: (rule: string) => never): string[] {
  if (!Array.isArray(value)) reject('must be a list of seat labels');
  if (value.length < 1) reject('must not be empty');
  // The length is checked before any label is read, so a huge list costs nothing.
  if (value.length > MAX_SEATS) reject(`must have at most ${MAX_SEATS} seats`);
  for (const label of value) {
    if (typeof label !== 'string' || !LABEL_PATTERN.test(label)) reject(LABEL_RULE);
  }
  return value as string[];
}

/**
 * `seats` of a new ticket type: 1 to 5,000 labels, none repeated in any
 * letter case. Returned as sent, in the order sent.
 */
export const newSeatLabels = v.custom<string[]>((value, reject) => {
  const labels = labelList(value, reject);
  const seen = new Set<string>();
  for (const label of labels) {
    const key = seatKey(label);
    if (seen.has(key)) reject('names a seat more than once (labels are compared without regard to case)');
    seen.add(key);
  }
  return labels;
});

/**
 * `seats` of an order line: a list of labels, returned as keys. A text that
 * cannot be a label names no seat, so it is refused here like an unknown one.
 */
export const orderSeatLabels = v.custom<string[]>((value, reject) => labelList(value, reject).map(seatKey));

export interface SeatItem {
  ticket_type_id: string;
  quantity?: number;
  /** Seat keys, as `orderSeatLabels` returns them. */
  seats?: string[];
}

export interface SeatRequest {
  /** Every item as a quantity: a line of seats counts its seats. */
  items: { ticket_type_id: string; quantity: number }[];
  /** The seat keys asked for, by ticket type, sorted. Absent for a ticket type bought by quantity. */
  seatsOf(ticketTypeId: string): string[] | undefined;
}

/**
 * Reads the items of an order body, which name either a `quantity` or
 * `seats`. 400 `validation_error` for an item with both or neither, for one
 * ticket type asked for both ways, and for a seat named twice in the order.
 * Seats are sorted, so their order in the body never matters.
 */
export function readSeatRequest(items: readonly SeatItem[]): SeatRequest {
  const seats = new Map<string, Set<string>>();
  const byQuantity = new Set<string>();
  const counted = items.map((item) => {
    if ((item.quantity === undefined) === (item.seats === undefined)) {
      throw validationError('Each item needs either quantity or seats, and not both');
    }
    if (item.seats === undefined) {
      byQuantity.add(item.ticket_type_id);
      return { ticket_type_id: item.ticket_type_id, quantity: item.quantity as number };
    }
    const named = seats.get(item.ticket_type_id) ?? new Set<string>();
    for (const key of item.seats) {
      if (named.has(key)) throw validationError('items names a seat more than once');
      named.add(key);
    }
    seats.set(item.ticket_type_id, named);
    return { ticket_type_id: item.ticket_type_id, quantity: item.seats.length };
  });
  for (const ticketTypeId of seats.keys()) {
    if (byQuantity.has(ticketTypeId)) {
      throw validationError('A ticket type is bought either by quantity or by seats, not both');
    }
  }
  return {
    items: counted,
    seatsOf: (ticketTypeId) => {
      const named = seats.get(ticketTypeId);
      return named ? [...named].sort() : undefined;
    },
  };
}
