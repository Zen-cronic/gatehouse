import { badRequest, validationError } from '../../http/errors';
import { v } from '../../http/validate';
import { MAX_FEE_CENTS, MAX_PER_ORDER, MAX_PRICE_CENTS, MAX_TAX_RATE_BPS, MAX_TICKET_QUANTITY } from '../../shared/limits';
import { newSeatLabels } from '../seats/labels';
import { isValidTimeZone, localToUtc, parseLocalTime } from './timezone';

// Input schemas for events and ticket types, and the checks that need more
// than one field (D16 to D22).

const LOCAL_TIME_HINT = 'must be a local time such as 2027-03-14T10:00, with no offset';

/** `YYYY-MM-DDTHH:mm` or `YYYY-MM-DDTHH:mm:ss`, kept exactly as sent (D18). */
const localTime = v.custom<string>((value, reject) => {
  if (typeof value === 'string' && value.length <= 19 && parseLocalTime(value)) return value;
  return reject(LOCAL_TIME_HINT);
});

/** An IANA zone name, kept as sent (D19). */
const timeZone = v.custom<string>((value, reject) => {
  if (typeof value === 'string' && isValidTimeZone(value)) return value;
  return reject('must be an IANA time zone name such as America/Toronto');
});

const title = v.string({ min: 1, max: 200 });
/** The event's tax rate in basis points: 1,300 is 13% (Addendum B). */
const taxRateBps = v.int({ min: 0, max: MAX_TAX_RATE_BPS });
const description = v.string({ max: 10_000 });

export const createEventBody = v.object({
  title,
  description: v.optional(description, ''),
  timezone: timeZone,
  starts_at_local: localTime,
  ends_at_local: localTime,
  team_id: v.optional(v.nullable(v.uuid()), null),
  tax_rate_bps: v.optional(taxRateBps, 0),
});

export const updateEventBody = v.object({
  title: v.optional(title),
  description: v.optional(description),
  timezone: v.optional(timeZone),
  starts_at_local: v.optional(localTime),
  ends_at_local: v.optional(localTime),
  team_id: v.optional(v.nullable(v.uuid())),
  tax_rate_bps: v.optional(taxRateBps),
});

const name = v.string({ min: 1, max: 200 });
const priceCents = v.int({ min: 0, max: MAX_PRICE_CENTS });
/** The service fee per ticket (Addendum B). */
const feeCents = v.int({ min: 0, max: MAX_FEE_CENTS });
const quantity = v.int({ min: 1, max: MAX_TICKET_QUANTITY });
const maxPerOrder = v.int({ min: 1, max: MAX_PER_ORDER });
const salesTime = v.nullable(v.timestamp());

export const createTicketTypeBody = v.object({
  name,
  price_cents: priceCents,
  fee_cents: v.optional(feeCents, 0),
  // Exactly one of the two: `quantity` for an unseated ticket type, `seats`
  // (a list of labels) for a seated one. See `ticketTypeStock`.
  quantity: v.optional(quantity),
  seats: v.optional(newSeatLabels),
  max_per_order: v.optional(maxPerOrder, 10),
  sales_start: v.optional(salesTime, null),
  sales_end: v.optional(salesTime, null),
});

export const updateTicketTypeBody = v.object({
  name: v.optional(name),
  price_cents: v.optional(priceCents),
  fee_cents: v.optional(feeCents),
  quantity: v.optional(quantity),
  max_per_order: v.optional(maxPerOrder),
  sales_start: v.optional(salesTime),
  sales_end: v.optional(salesTime),
});

/**
 * What a new ticket type is made of: a quantity, or named seats whose number
 * is the quantity (Addendum B). Both or neither is 400 `validation_error`.
 */
export function ticketTypeStock(body: { quantity?: number; seats?: string[] }): { quantity: number; seats: string[] | null } {
  if (body.seats !== undefined && body.quantity !== undefined) {
    throw validationError('Send either quantity or seats, not both');
  }
  if (body.seats !== undefined) return { quantity: body.seats.length, seats: body.seats };
  if (body.quantity === undefined) throw validationError('quantity is required, or seats for a seated ticket type');
  return { quantity: body.quantity, seats: null };
}

export const publicListQuery = v.query({
  org: v.optional(v.string({ max: 100 })),
});

function resolveOne(field: string, local: string, zone: string): Date {
  const wall = parseLocalTime(local);
  if (!wall) throw validationError(`${field} ${LOCAL_TIME_HINT}`);
  const instant = localToUtc(wall, zone);
  if (!instant) {
    throw badRequest('invalid_local_time', `${field} does not exist in this time zone: the clocks skip it`);
  }
  const year = instant.getUTCFullYear();
  if (year < 1 || year > 9999) throw validationError(`${field} is out of range`);
  return instant;
}

/**
 * The UTC instants of an event's local times in its zone. A time in a
 * spring-forward gap is 400 `invalid_local_time`; a time in a fall-back
 * overlap takes the earlier occurrence; the end must be after the start.
 */
export function resolveEventTimes(zone: string, startsLocal: string, endsLocal: string): { startsAt: Date; endsAt: Date } {
  const startsAt = resolveOne('starts_at_local', startsLocal, zone);
  const endsAt = resolveOne('ends_at_local', endsLocal, zone);
  if (endsAt.getTime() <= startsAt.getTime()) throw validationError('ends_at_local must be after starts_at_local');
  return { startsAt, endsAt };
}

/** D20: when both are set, `sales_end` must be after `sales_start`. */
export function checkSalesWindow(salesStart: Date | null, salesEnd: Date | null): void {
  if (salesStart && salesEnd && salesEnd.getTime() <= salesStart.getTime()) {
    throw validationError('sales_end must be after sales_start');
  }
}
