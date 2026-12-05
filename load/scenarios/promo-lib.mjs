// Shared helpers for the promo-code scenarios (Addendum B, 1. Promo codes).
// Run with BASE_URL pointing at the stack under test, for example
//   BASE_URL=http://localhost:8192 node load/scenarios/promo-p1-exhaust.mjs
import { randomBytes, randomUUID } from 'node:crypto';
import { api, code, listAll, show } from '../lib.mjs';

export function promoCode(prefix = 'LP') {
  return `${prefix}-${randomBytes(4).toString('hex')}`.toUpperCase();
}

export async function createPromo(token, orgId, eventId, fields = {}) {
  const body = { code: promoCode(), discount_type: 'percent', discount_value: 10, ...fields };
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/promo-codes`, { token, body });
  if (res.status !== 201) throw new Error(`create promo failed: ${show(res, body)}`);
  return res.body.promo_code;
}

/** Reads one code back through the promo list route. */
export async function readPromo(token, orgId, eventId, promoId) {
  const items = await listAll(token, `/api/orgs/${orgId}/events/${eventId}/promo-codes`);
  return items.find((p) => p.id === promoId) || null;
}

export function patchPromo(token, orgId, eventId, promoId, body) {
  return api('PATCH', `/api/orgs/${orgId}/events/${eventId}/promo-codes/${promoId}`, { token, body });
}

export function promoOrder(token, eventId, items, promo, key = randomUUID()) {
  const body = promo === undefined ? { items } : { items, promo_code: promo };
  return api('POST', `/api/events/${eventId}/orders`, { token, body, headers: { 'idempotency-key': key } });
}

export async function readOrder(token, orderId) {
  const res = await api('GET', `/api/orders/${orderId}`, { token });
  return res.status === 200 ? res.body.order : { error: show(res) };
}

export function cancelOrder(token, orderId) {
  return api('POST', `/api/orders/${orderId}/cancel`, { token });
}

export const is409 = (r, c) => r.status === 409 && code(r) === c;
