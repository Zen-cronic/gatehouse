// P13: order creation and payment while 20 lead webhooks and 5 owner webhooks
// are registered (to a host that never resolves, so nothing leaves the
// machine). 50 clients, 60 s after a 10 s ramp. Pass: p95 under 500 ms, only 2xx.
import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';
import { BASE, pickOne, post, requireRoute, seed, steady, uuid, ZERO } from './common.js';

const not2xx = new Rate('not_2xx');
export const options = {
  scenarios: { main: steady },
  thresholds: {
    'http_req_duration{name:P13 order creation}': ['p(95)<500'],
    'http_req_duration{name:P13 payment}': ['p(95)<500'],
    server_errors: ['count==0'],
    not_2xx: ['rate==0'],
  },
};

const leads = (seed.teams?.staff || []).filter((s) => s.leads.length);
const hook = (token, i) => http.post(`${BASE}/api/orgs/${seed.org_id}/webhooks`, JSON.stringify({ url: `http://gatehouse-receiver.invalid/p13/${i}`, events: ['order.paid', 'order.refunded'] }), { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });

export function setup() {
  requireRoute('GET', `/api/orgs/${ZERO}/teams`);
  const made = [];
  for (let i = 0; i < 20; i++) {
    const lead = leads[i % leads.length];
    const res = hook(lead.token, i);
    if (res.status !== 201) throw new Error(`lead webhook ${res.status} ${res.body}`);
    made.push({ id: res.json().webhook.id, token: lead.token });
  }
  for (let i = 0; i < 5; i++) {
    const res = hook(seed.owner.token, 20 + i);
    if (res.status !== 201) throw new Error(`owner webhook ${res.status} ${res.body}`);
    made.push({ id: res.json().webhook.id, token: seed.owner.token });
  }
  return { made };
}

export default function () {
  const ev = pickOne(seed.events);
  const buyer = pickOne(seed.buyers);
  const o = post(`/api/events/${ev.id}/orders`, { items: [{ ticket_type_id: ev.general, quantity: 1 }] }, buyer.token, 'P13 order creation', { 'Idempotency-Key': uuid() });
  not2xx.add(o.status < 200 || o.status > 299);
  if (o.status !== 201) return;
  const p = post(`/api/orders/${o.json().order.id}/pay`, { card_number: '4242424242424242' }, buyer.token, 'P13 payment');
  not2xx.add(p.status < 200 || p.status > 299);
  check(p, { 'paid 200': (r) => r.status === 200 });
}

export function teardown(data) {
  for (const w of data.made) http.del(`${BASE}/api/orgs/${seed.org_id}/webhooks/${w.id}`, null, { headers: { Authorization: `Bearer ${w.token}` } });
}
