// Shared helpers for the reserved-seat load scenarios (Addendum B, part 3).
// Node 24, global fetch, no dependencies. Black box: HTTP only, end state read
// back through the API.

import { randomUUID } from 'node:crypto';
import { api, code, createEvent, createOrg, listAll, publish, show } from './lib.mjs';

// A response slower than this fails a round. 2,000 ms unless SLOW_MS is set:
// the runs with 200 buyers on one ticket type set it to the client's timeout,
// since the spec asks there for a normal response and no timeout
// (docs/TEST-PLAN.md, "Reserved seats").
export const SLOW_MS = Number(process.env.SLOW_MS || 2000);

/** n seat labels like R0-1 ... R49-100 (rows of 100). */
export function seatLabels(n, prefix = 'R') {
  return Array.from({ length: n }, (_, i) => `${prefix}${Math.floor(i / 100)}-${(i % 100) + 1}`);
}

export function pickSeats(labels, k) {
  const out = new Set();
  while (out.size < Math.min(k, labels.length)) out.add(labels[Math.floor(Math.random() * labels.length)]);
  return [...out];
}

export const rint = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));

/** A published event with one seated ticket type (plus any extra types), in `org` or in a fresh org. */
export async function setupSeated(owner, labels, { price_cents = 3000, max_per_order = 10, name = 'Stalls', extra = [], org: inOrg = null } = {}) {
  const org = inOrg ?? (await createOrg(owner.token));
  const event = await createEvent(owner.token, org.id);
  const body = { name, price_cents, seats: labels, max_per_order };
  const res = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, { token: owner.token, body, timeoutMs: 60000 });
  if (res.status !== 201) throw new Error(`create seated type failed: ${show(res)}`);
  const others = [];
  for (const t of extra) {
    const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, { token: owner.token, body: t });
    if (r.status !== 201) throw new Error(`create type failed: ${show(r, t)}`);
    others.push(r.body.ticket_type);
  }
  await publish(owner.token, org.id, event.id);
  return { org, event, tt: res.body.ticket_type, others };
}

export function seatOrder(token, eventId, ttId, seats, key = randomUUID()) {
  return api('POST', `/api/events/${eventId}/orders`, {
    token, body: { items: [{ ticket_type_id: ttId, seats }] }, headers: { 'idempotency-key': key }, timeoutMs: 15000,
  });
}

/**
 * Checks every response is a normal one: an allowed "status" or "status code"
 * key, never 5xx or no response, and never slower than SLOW_MS.
 */
export function checkAnswers(responses, allowed, label) {
  const problems = [];
  let worst = 0;
  for (const r of responses) {
    worst = Math.max(worst, r.ms || 0);
    const k = r.status === 0 ? 'no_response' : code(r) ? `${r.status} ${code(r)}` : `${r.status}`;
    if (!allowed.includes(k) && !allowed.includes(String(r.status))) problems.push(`${label}: unexpected ${k} (${Math.round(r.ms)} ms): ${show(r)}`);
    else if (r.ms > SLOW_MS) problems.push(`${label}: slow ${Math.round(r.ms)} ms: ${show(r)}`);
  }
  return { problems: problems.slice(0, 5), count: problems.length, worst: Math.round(worst) };
}

/**
 * Reads orders, tickets, the seat map and `remaining` back and checks:
 * no seat in two live orders or on two valid tickets; held = in a pending
 * order, sold = on a valid ticket of a paid order, the rest available; and
 * `remaining` equals the available count. With `cancelled`, the event is off
 * the public routes, so instead: no order pending or paid, every ticket void.
 */
export async function checkSeats(owner, org, event, tt, labels, { cancelled = false } = {}) {
  const problems = [];
  const now = Date.now();
  const orders = (await listAll(owner.token, `/api/orgs/${org.id}/orders`)).filter((o) => o.event_id === event.id);
  const tickets = (await listAll(owner.token, `/api/orgs/${org.id}/events/${event.id}/attendees`)).filter((t) => t.ticket_type_id === tt.id);
  const byOrder = new Map(orders.map((o) => [o.id, o]));
  const statuses = {};
  for (const o of orders) statuses[o.status] = (statuses[o.status] || 0) + 1;

  if (cancelled) {
    for (const o of orders) if (o.status === 'pending' || o.status === 'paid' || o.status === 'partially_refunded') problems.push(`order ${o.id} is ${o.status} after the event was cancelled`);
    for (const t of tickets) if (t.status !== 'void') problems.push(`ticket ${t.id} seat ${t.seat} is ${t.status} after the event was cancelled`);
    return { problems: problems.slice(0, 8), counts: { orders: orders.length, tickets: tickets.length, ...statuses } };
  }

  const held = new Map();
  for (const o of orders) {
    if (o.status !== 'pending' || Date.parse(o.expires_at) <= now) continue;
    for (const it of o.items) {
      if (it.ticket_type_id !== tt.id) continue;
      for (const s of it.seats || []) {
        const k = s.toUpperCase();
        if (held.has(k)) problems.push(`seat ${s} held by two pending orders ${held.get(k)} and ${o.id}`);
        held.set(k, o.id);
      }
    }
  }
  const sold = new Map();
  for (const t of tickets) {
    if (t.status === 'void') continue;
    const k = (t.seat || '').toUpperCase();
    if (!t.seat) problems.push(`ticket ${t.id} of a seated type has no seat`);
    if (sold.has(k)) problems.push(`seat ${t.seat} on two live tickets ${sold.get(k)} and ${t.id}`);
    sold.set(k, t.id);
    const o = byOrder.get(t.order_id);
    if (o && !['paid', 'partially_refunded'].includes(o.status)) problems.push(`live ticket ${t.id} belongs to order ${o.id} in status ${o.status}`);
    if (held.has(k)) problems.push(`seat ${t.seat} both sold (ticket ${t.id}) and held (order ${held.get(k)})`);
  }

  const map = await listAll(null, `/api/events/${event.id}/ticket-types/${tt.id}/seats`);
  const counts = { available: 0, held: 0, sold: 0 };
  if (map.length !== labels.length) problems.push(`seat map has ${map.length} seats, expected ${labels.length}`);
  map.forEach((s, i) => {
    counts[s.status] = (counts[s.status] || 0) + 1;
    if (labels[i] !== undefined && s.label !== labels[i]) { if (problems.length < 8) problems.push(`seat map position ${i} is ${s.label}, created as ${labels[i]}`); }
    const k = s.label.toUpperCase();
    const want = sold.has(k) ? 'sold' : held.has(k) ? 'held' : 'available';
    if (s.status !== want && problems.length < 8) problems.push(`seat ${s.label} shows ${s.status}, orders and tickets say ${want}`);
  });
  const detail = await api('GET', `/api/events/${event.id}`);
  const rem = detail.body?.ticket_types?.find((t) => t.id === tt.id)?.remaining;
  if (rem !== counts.available) problems.push(`remaining is ${rem}, seat map shows ${counts.available} available`);
  return { problems: problems.slice(0, 8), counts: { ...counts, remaining: rem, orders: orders.length, ...statuses } };
}
