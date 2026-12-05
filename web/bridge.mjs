import { createHash } from 'node:crypto';
import { normalizeAttempt, countTickets } from './public/booking.js';
export const failure = (status, code) => Object.assign(new Error(code), { status, code });
export const guestTag = (token) =>
  createHash('sha256')
    .update('gatehouse attendee session\0')
    .update(token)
    .digest('base64url')
    .slice(0, 24);
export function orderView(order) {
  try {
    countTickets(order.items);
    const { id, event_id, status, total_cents, expires_at } = order;
    if (
      typeof id !== 'string' ||
      typeof event_id !== 'string' ||
      typeof status !== 'string' ||
      !Number.isSafeInteger(total_cents)
    )
      throw Error();
    const items = order.items.map(({ ticket_type_id, quantity, price_cents }) => ({
      ticket_type_id,
      quantity,
      price_cents,
    }));
    return { id, event_id, status, total_cents, expires_at, items };
  } catch {
    throw failure(502, 'unavailable');
  }
}
export async function createBooking(eventId, token, input, upstream) {
  const { key, items } = normalizeAttempt(input);
  if (input.guest !== guestTag(token)) throw failure(409, 'session_changed');
  const data = await upstream('/events/' + eventId + '/orders', {
    method: 'POST',
    token,
    key,
    body: { items },
  });
  return orderView(data?.order);
}
