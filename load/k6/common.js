// Shared pieces for the k6 performance scenarios P1 to P10.
// Run inside the grafana/k6 image with load/ mounted at /load (see load/run.sh).

import http from 'k6/http';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

export const BASE = (__ENV.BASE_URL || 'http://host.docker.internal:8186').replace(/\/$/, '');
export const seed = JSON.parse(open(__ENV.SEED || '/load/.seed.json'));
export const serverErrors = new Counter('server_errors');

const rnd = (n) => Math.floor(Math.random() * n);
export const pickOne = (list) => list[rnd(list.length)];

function auth(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function get(path, token, name) {
  const res = http.get(BASE + path, { headers: auth(token), tags: { name: name || path } });
  if (res.status >= 500 || res.status === 0) serverErrors.add(1, { name: name || path });
  return res;
}

export function post(path, body, token, name, headers = {}) {
  const res = http.post(BASE + path, JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', ...auth(token), ...headers },
    tags: { name: name || path },
  });
  if (res.status >= 500 || res.status === 0) serverErrors.add(1, { name: name || path });
  return res;
}

/** Aborts the run with a SKIP line when a route is not built (404 not_found with no token). */
export function requireRoute(method, path) {
  const res = http.request(method, BASE + path, method === 'GET' ? null : '{}', { headers: { 'Content-Type': 'application/json' } });
  let code = null;
  try { code = res.json().error.code; } catch (e) { code = null; }
  if (res.status === 404 && code === 'not_found') exec.test.abort(`SKIP route ${method} ${path} answers 404 not_found (not built yet)`);
}

export const ZERO = '00000000-0000-4000-8000-000000000000';

export const steady = {
  executor: 'ramping-vus',
  startVUs: 0,
  stages: [{ duration: '10s', target: 50 }, { duration: '60s', target: 50 }],
  gracefulRampDown: '5s',
};

export function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = rnd(16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// The single reads P1 to P6, by name.
export const reads = {
  P1: () => get('/api/events', null, 'P1 public event list'),
  P2: () => get(`/api/events/${pickOne(seed.events).id}`, null, 'P2 public event detail'),
  P3: () => {
    const o = pickOne(seed.orders);
    return get(`/api/orders/${o.id}`, seed.buyers[o.buyer].token, 'P3 order detail');
  },
  P4: () => {
    const first = get(`/api/orgs/${seed.org_id}/orders`, seed.owner.token, 'P4 org order list');
    let next = null;
    try { next = first.json().next_cursor; } catch (e) { next = null; }
    if (next && Math.random() < 0.5) get(`/api/orgs/${seed.org_id}/orders?cursor=${encodeURIComponent(next)}`, seed.owner.token, 'P4 org order list');
    return first;
  },
  P5: () => get(`/api/orgs/${seed.org_id}/events/${pickOne(seed.events).id}/attendees`, seed.staff.token, 'P5 attendee list'),
  P6: () => get(`/api/orgs/${seed.org_id}/ledger`, seed.owner.token, 'P6 ledger'),
};

export function createOrder() {
  const ev = pickOne(seed.events);
  const buyer = pickOne(seed.buyers);
  const res = post(`/api/events/${ev.id}/orders`, { items: [{ ticket_type_id: ev.general, quantity: 1 }] }, buyer.token, 'P7 order creation', { 'Idempotency-Key': uuid() });
  return { res, buyer };
}

// The P8 mix: 60% reads from P1 to P6, 25% order creation, 10% payment, 5% check-in.
// Each VU pays its own pending orders; check-ins use seeded codes, each once.
const pendingByVu = [];
export function mixed(codes) {
  const r = Math.random();
  if (r < 0.6) {
    reads[pickOne(['P1', 'P2', 'P3', 'P4', 'P5', 'P6'])]();
  } else if (r < 0.85) {
    const { res, buyer } = createOrder();
    if (res.status === 201) pendingByVu.push({ id: res.json().order.id, token: buyer.token });
  } else if (r < 0.95) {
    const o = pendingByVu.shift();
    if (o) post(`/api/orders/${o.id}/pay`, { card_number: '4242424242424242' }, o.token, 'P8 payment');
    else createOrder();
  } else {
    const c = codes[exec.scenario.iterationInTest % codes.length];
    post(`/api/orgs/${seed.org_id}/events/${c.event}/check-in`, { code: c.code }, seed.staff.token, 'P8 check-in');
  }
}

/** Collects valid ticket codes for check-in, from the attendee lists (staff can see codes, D30). */
export function collectCodes(nEvents) {
  const codes = [];
  for (const ev of seed.events.slice(0, nEvents)) {
    let cursor = null;
    do {
      const res = http.get(`${BASE}/api/orgs/${seed.org_id}/events/${ev.id}/attendees?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: auth(seed.staff.token) });
      if (res.status !== 200) break;
      const body = res.json();
      for (const t of body.items) if (t.status === 'valid' && t.code) codes.push({ event: ev.id, code: t.code });
      cursor = body.next_cursor;
    } while (cursor);
  }
  return codes;
}
