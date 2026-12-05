// P7, single-type shape: 50 clients all ordering 1 ticket of ONE ticket type
// with large stock (1,000,000, created in setup), 60 s after a 10 s ramp.
// Reported next to P7's spread shape (orders across 100 events). The spec
// leaves this shape open. Pass: p95 under 500 ms, no 5xx; the report gives
// successful creations per second.
import { check } from 'k6';
import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';
import { BASE, pickOne, post, requireRoute, seed, steady, uuid, ZERO } from './common.js';

const created = new Counter('orders_created');
const notCreated = new Rate('not_201');
export const options = {
  scenarios: { main: steady },
  thresholds: { 'http_req_duration{scenario:main}': ['p(95)<500'], server_errors: ['count==0'], not_201: ['rate<1'] },
};

export function setup() {
  requireRoute('POST', `/api/events/${ZERO}/orders`);
  const ev = seed.events[0];
  const res = http.post(`${BASE}/api/orgs/${seed.org_id}/events/${ev.id}/ticket-types`, JSON.stringify({ name: 'Standing Room', price_cents: 3000, quantity: 1000000, max_per_order: 10 }), { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seed.owner.token}` } });
  if (res.status !== 201) throw new Error(`ticket type ${res.status} ${res.body}`);
  return { event: ev.id, tt: res.json().ticket_type.id };
}

export default function (data) {
  const res = post(`/api/events/${data.event}/orders`, { items: [{ ticket_type_id: data.tt, quantity: 1 }] }, pickOne(seed.buyers).token, 'P7single order creation', { 'Idempotency-Key': uuid() });
  created.add(res.status === 201 ? 1 : 0);
  notCreated.add(res.status !== 201);
  check(res, { 'status 201': (r) => r.status === 201 });
}
