// k6 load test template. Copy it next to the service (for example load/orders.k6.js) and fill in the TODOs.
//
// Run:   k6 run -e BASE_URL=http://localhost:8080 -e API_TOKEN="$API_TOKEN" load/orders.k6.js
// One scenario:  k6 run -e SCENARIO=burst ...
//
// Scenarios
//   smoke     1 virtual user for 30s: does the endpoint work at all
//   load      ramps to the expected peak and holds it: latency and error rate
//   burst     many virtual users send the SAME idempotency key at once: one effect only
//   oversell  more users than there is capacity claim at once: never more than the capacity
//
// setup() creates the users and the limited resource through the API, once, before any scenario.
// teardown() reads the data back and counts every broken invariant in invariant_failures, whose
// threshold is count==0: a 200 on every request does not prove nothing was lost or doubled.
// Thresholds are set before the run. Delete the parts your API does not have.

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
const TOKEN = __ENV.API_TOKEN || '';
const PEAK_VUS = Number(__ENV.PEAK_VUS || 50);
const BURST_KEY = __ENV.BURST_KEY || `burst-${Date.now()}`;
const USERS = Number(__ENV.USERS || 60);
const CAPACITY = Number(__ENV.CAPACITY || 10); // keep well below USERS so the oversell run competes

const created = new Counter('created');
const duplicates = new Counter('duplicate_responses');
const claimed = new Counter('claimed');
const invariantFailures = new Counter('invariant_failures');

const all = {
  smoke: { executor: 'constant-vus', vus: 1, duration: '30s', exec: 'normal', tags: { scenario: 'smoke' } },
  load: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '1m', target: PEAK_VUS },
      { duration: '3m', target: PEAK_VUS },
      { duration: '30s', target: 0 },
    ],
    exec: 'normal',
    startTime: '30s',
    tags: { scenario: 'load' },
  },
  burst: {
    executor: 'per-vu-iterations',
    vus: 25,
    iterations: 1,
    exec: 'sameKey',
    startTime: __ENV.SCENARIO ? '0s' : '5m30s',
    tags: { scenario: 'burst' },
  },
  oversell: {
    executor: 'per-vu-iterations',
    vus: USERS,
    iterations: 1,
    exec: 'claim',
    startTime: __ENV.SCENARIO ? '0s' : '6m',
    tags: { scenario: 'oversell' },
  },
};

export const options = {
  scenarios: __ENV.SCENARIO ? { [__ENV.SCENARIO]: { ...all[__ENV.SCENARIO], startTime: '0s' } } : all,
  thresholds: {
    // TODO: set from the plan, before running
    'http_req_failed{scenario:load}': ['rate<0.01'],
    'http_req_duration{scenario:load}': ['p(95)<300', 'p(99)<800'],
    'checks{scenario:smoke}': ['rate==1'],
    // Exactly one create for the shared key; the rest must be replays or 409
    created: ['count<=' + (__ENV.SCENARIO === 'burst' ? 1 : 1000000)],
    // Never more successful claims than the capacity, and every read-back check holds
    claimed: [`count<=${CAPACITY}`],
    invariant_failures: ['count==0'],
  },
};

function headers(idempotencyKey, token = TOKEN) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (idempotencyKey) h['Idempotency-Key'] = idempotencyKey;
  return { headers: h };
}

function body() {
  // TODO: a realistic, generated request body. Never real user data.
  return JSON.stringify({ sku: 'TEST-SKU-1', quantity: 1 });
}

export function normal() {
  const res = http.post(`${BASE_URL}/api/orders`, body(), headers(`load-${__VU}-${__ITER}`)); // TODO: endpoint
  check(res, {
    'status is 201': r => r.status === 201,
    'has an id': r => !!(r.json() && r.json().id),
  });
  if (res.status === 201) created.add(1);
  sleep(1);
}

export function sameKey() {
  const res = http.post(`${BASE_URL}/api/orders`, body(), headers(BURST_KEY)); // TODO: endpoint
  check(res, { 'created, replayed or conflict': r => [200, 201, 409].includes(r.status) });
  if (res.status === 201) created.add(1);
  else duplicates.add(1);
}

// Runs once before every scenario. Its return value is passed to each exec function and to teardown().
export function setup() {
  claimed.add(0); // a sample even when no scenario claims, so the threshold always has data
  const run = Date.now();
  const tokens = [];
  for (let i = 0; i < USERS; i++) {
    // TODO: the sign-up (or login) route and body. Generated users only.
    const res = http.post(`${BASE_URL}/api/auth/signup`, JSON.stringify({ email: `load-${run}-${i}@example.test`, password: `load-${run}-${i}-pw` }), headers());
    if (!check(res, { 'setup: user created': r => r.status === 201 })) throw new Error(`setup: sign-up returned ${res.status}`);
    tokens.push(res.json('token'));
  }
  // TODO: the limited resource (stock, seats, slots) with CAPACITY units
  const res = http.post(`${BASE_URL}/api/items`, JSON.stringify({ name: `load-${run}`, capacity: CAPACITY }), headers(null, tokens[0]));
  if (!check(res, { 'setup: resource created': r => r.status === 201 })) throw new Error(`setup: create returned ${res.status}`);
  return { tokens, itemId: res.json('id') };
}

// Every user claims one unit at the same moment. Expected: CAPACITY successes, the rest refused.
export function claim(data) {
  const token = data.tokens[(__VU - 1) % data.tokens.length];
  const res = http.post(`${BASE_URL}/api/items/${data.itemId}/claims`, JSON.stringify({ quantity: 1 }), headers(`claim-${__VU}`, token)); // TODO: endpoint
  check(res, { 'claimed, or refused as sold out': r => [201, 409].includes(r.status) });
  if (res.status === 201) claimed.add(1);
}

// Read the data back after every scenario and count each invariant that does not hold.
export function teardown(data) {
  invariantFailures.add(0); // a sample even when nothing fails, so the threshold always has data
  const fail = (name, ok) => { if (!check(null, { [`invariant: ${name}`]: () => ok })) invariantFailures.add(1); };
  const res = http.get(`${BASE_URL}/api/items/${data.itemId}`, headers(null, data.tokens[0])); // TODO: read route and field names
  fail('the resource reads back', res.status === 200);
  if (res.status !== 200) return;
  const item = res.json();
  fail('never more claimed than the capacity', item.claimed <= CAPACITY);
  fail('remaining is never negative', item.remaining >= 0);
  fail('claimed plus remaining equals the capacity', item.claimed + item.remaining === CAPACITY);
  // TODO: one check per invariant from the plan: one row per idempotency key, no duplicate business
  // keys, each user's own list matches what the server counted.
}
