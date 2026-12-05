// Transfer performance at 50 concurrent clients (k6). Phases, one after the
// other, each a 10 s ramp to 50 clients and then a hold at 50:
//   1 GET /api/tickets/{id}      45 s; the holder of 4,000 tickets and the recipient of 1,000
//   2 GET /api/me/tickets        45 s; the holder of 4,000 tickets: first page, limit=100, and a random deeper page
//   3 check-in                   45 s; all 50 clients check in fresh codes, each once; one in 20 is the new
//                                code of a transferred ticket
//   4 mix                        30 s; the shape of the earlier check-in figure (P8: check-in was 5% of a
//                                50-client mix): 5% check-ins, 95% reads of the routes above
//   5 control                    20 s; the attendee list of a 100-ticket event, the route and data size of the
//                                earlier "P5 attendee list" figure, to tie this client and stack to it
//   6 big list                   15 s; the attendee list of the 80,000-ticket door event (observation only)
//
// Thresholds, written before the run:
//   every route p95 under 500 ms (the big list is only recorded), no 5xx and no timeouts;
//   check-in p95 under 56 ms, alone and in the mix (the latest earlier run, 1259-1722961: 45 ms, plus 25%);
//   GET /api/me/tickets first page p95 under 26 ms (the earlier attendee list, 21 ms, plus 25%).
// GET /api/tickets/{id} is a new route with no earlier number; only the 500 ms target applies.
//
// The earlier figures came from the same client (k6 in Docker through
// host.docker.internal, 50 clients) on the probe stack, with events of 100 tickets.
//
// Run, with the seed line from load/transfers-perf-seed.mjs:
//   docker run --rm -i --add-host=host.docker.internal:host-gateway -e SEED="$(cat seed.json)" \
//     -e BASE_URL=http://host.docker.internal:8190 grafana/k6 run --quiet - < load/transfers-perf-k6.mjs
import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const PORT = __ENV.PORT || '8190';
const BASE = (__ENV.BASE_URL || `http://host.docker.internal:${PORT}`).replace(/\/$/, '');
// Only this machine, on the port given: localhost or 127.0.0.1, or the host as
// seen from the k6 container (host.docker.internal).
if (!new RegExp(`^http://(localhost|127\\.0\\.0\\.1|host\\.docker\\.internal):${PORT}$`).test(BASE)) throw new Error(`refusing to run against ${BASE}: only localhost on port ${PORT}`);
const seed = JSON.parse(__ENV.SEED);
const HOLD = __ENV.HOLD || '45s';

const serverErrors = new Counter('server_errors');
const noResponse = new Counter('no_response');
const unexpected = new Counter('unexpected_status');
const checkin200 = new Counter('checkin_200');
const checkin409 = new Counter('checkin_409');
const checkinOk = new Trend('checkin_ok_ms', true);
const checkinMovedOk = new Trend('checkin_transferred_ok_ms', true);
const checkinRepeat = new Trend('checkin_repeat_ms', true);

const phase = (exec_, startTime, hold = HOLD) => ({ executor: 'ramping-vus', exec: exec_, startTime, startVUs: 0, stages: [{ duration: '10s', target: 50 }, { duration: hold, target: 50 }], gracefulRampDown: '5s', gracefulStop: '10s' });
// PHASES picks and orders the phases, e.g. -e PHASES=mix,control,checkin (default: all six).
const HOLDS = { ticket: HOLD, mine: HOLD, checkin: HOLD, mix: '30s', control: '20s', big: '15s' };
const scenarios = {};
let startAt = 0;
for (const p of (__ENV.PHASES || 'ticket,mine,checkin,mix,control,big').split(',')) {
  scenarios[p] = phase(p, `${startAt}s`, HOLDS[p]);
  startAt += 10 + parseInt(HOLDS[p], 10) + 7;
}
const NAMES = ['GET ticket (holder)', 'GET ticket (recipient)', 'me/tickets first page', 'me/tickets limit=100', 'me/tickets deep page', 'check-in', 'attendee list (control)',
  'mix check-in', 'mix GET ticket', 'mix me/tickets first page', 'mix attendee list'];
const thresholds = {
  server_errors: ['count==0'],
  no_response: ['count==0'],
  'http_req_duration{name:check-in}': ['p(95)<500', 'p(95)<56'],
  'http_req_duration{name:me/tickets first page}': ['p(95)<500', 'p(95)<26'],
  'http_req_duration{scenario:ticket}': ['p(95)<500'],
  'http_req_duration{scenario:mine}': ['p(95)<500'],
  'http_req_duration{scenario:control}': ['p(95)<500'],
  'http_req_duration{name:mix check-in}': ['p(95)<500', 'p(95)<56'],
  'http_req_duration{name:attendee list (big event)}': ['p(95)<100000'],
  checkin_ok_ms: ['p(95)<500'],
  checkin_transferred_ok_ms: ['p(95)<500'],
  checkin_repeat_ms: ['p(95)<100000'],
};
for (const n of NAMES) if (!thresholds[`http_req_duration{name:${n}}`]) thresholds[`http_req_duration{name:${n}}`] = ['p(95)<500'];

export const options = {
  setupTimeout: '240s',
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max', 'count'],
  scenarios,
  thresholds,
};

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const rnd = (n) => Math.floor(Math.random() * n);

function count(res, name) {
  if (res.status === 0) noResponse.add(1, { name });
  else if (res.status >= 500) serverErrors.add(1, { name });
  if (res.status === 0 || res.status >= 500) console.error(`${new Date().toISOString()} ${name} -> ${res.status} ${res.error || ''} ${String(res.body || '').slice(0, 200)} (${Math.round(res.timings.duration)} ms)`);
}
function get(path, token, name) {
  const res = http.get(BASE + path, { headers: auth(token), tags: { name } });
  count(res, name);
  if (!check(res, { 'status 200': (r) => r.status === 200 })) unexpected.add(1, { name });
  return res;
}

function pages(path, token, each) {
  let cursor = null;
  const cursors = [];
  do {
    const res = http.get(`${BASE}${path}${path.includes('?') ? '&' : '?'}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: auth(token), tags: { name: 'setup' } });
    if (res.status !== 200) throw new Error(`setup: ${path} -> ${res.status} ${res.body}`);
    const body = res.json();
    for (const item of body.items) each(item);
    cursor = body.next_cursor;
    if (cursor) cursors.push(cursor);
  } while (cursor);
  return cursors;
}

export function setup() {
  const held = [];
  const cursors = pages('/api/me/tickets', seed.holder, (t) => held.push(t.id));
  const got = [];
  pages('/api/me/tickets', seed.recipient, (t) => got.push(t.id));
  const moved = [];
  pages(`/api/orgs/${seed.org_id}/events/${seed.holder_event}/attendees`, seed.owner, (t) => { if (t.status === 'valid' && t.transfer_count > 0 && t.code) moved.push(t.code); });
  const door = [];
  pages(`/api/orgs/${seed.org_id}/events/${seed.door_event}/attendees`, seed.owner, (t) => { if (t.status === 'valid' && t.code) door.push(t.code); });
  console.log(`setup: holder ${held.length} tickets, recipient ${got.length}, transferred codes ${moved.length}, door codes ${door.length}, ${cursors.length} cursors`);
  if (!held.length || !got.length || !moved.length || !door.length) throw new Error('setup: the seed is missing data');
  return { held, got, moved, door, cursors };
}

export function ticket(data) {
  if (Math.random() < 0.8) get(`/api/tickets/${data.held[rnd(data.held.length)]}`, seed.holder, 'GET ticket (holder)');
  else get(`/api/tickets/${data.got[rnd(data.got.length)]}`, seed.recipient, 'GET ticket (recipient)');
}

export function mine(data) {
  const r = Math.random();
  if (r < 0.5) get('/api/me/tickets', seed.holder, 'me/tickets first page');
  else if (r < 0.75) get('/api/me/tickets?limit=100', seed.holder, 'me/tickets limit=100');
  else get(`/api/me/tickets?limit=100&cursor=${encodeURIComponent(data.cursors[rnd(data.cursors.length)])}`, seed.holder, 'me/tickets deep page');
}

export function checkin(data) {
  const i = exec.scenario.iterationInTest;
  const k = Math.floor(i / 20);
  const useMoved = i % 20 === 0 && k < data.moved.length;
  const event = useMoved ? seed.holder_event : seed.door_event;
  const code = useMoved ? data.moved[k] : data.door[(i - Math.min(k + 1, data.moved.length)) % data.door.length];
  const res = http.post(`${BASE}/api/orgs/${seed.org_id}/events/${event}/check-in`, JSON.stringify({ code }), { headers: { 'Content-Type': 'application/json', ...auth(seed.owner) }, tags: { name: 'check-in' } });
  count(res, 'check-in');
  if (res.status === 200) {
    checkin200.add(1);
    (useMoved ? checkinMovedOk : checkinOk).add(res.timings.duration);
  } else if (res.status === 409) {
    checkin409.add(1);
    checkinRepeat.add(res.timings.duration);
  } else unexpected.add(1, { name: 'check-in' });
}

// Check-ins here take codes from the far end of the door list, which phase 3 does not reach.
export function mix(data) {
  const r = Math.random();
  if (r < 0.05) {
    const code = data.door[data.door.length - 1 - (exec.scenario.iterationInTest % data.door.length)];
    const res = http.post(`${BASE}/api/orgs/${seed.org_id}/events/${seed.door_event}/check-in`, JSON.stringify({ code }), { headers: { 'Content-Type': 'application/json', ...auth(seed.owner) }, tags: { name: 'mix check-in' } });
    count(res, 'mix check-in');
    if (res.status === 200) checkin200.add(1);
    else if (res.status === 409) checkin409.add(1);
    else unexpected.add(1, { name: 'mix check-in' });
  } else if (r < 0.55) get(`/api/tickets/${data.held[rnd(data.held.length)]}`, seed.holder, 'mix GET ticket');
  else if (r < 0.8) get('/api/me/tickets', seed.holder, 'mix me/tickets first page');
  else get(`/api/orgs/${seed.org_id}/events/${seed.small_event}/attendees`, seed.owner, 'mix attendee list');
}

export function control() {
  get(`/api/orgs/${seed.org_id}/events/${seed.small_event}/attendees`, seed.owner, 'attendee list (control)');
}

export function big() {
  get(`/api/orgs/${seed.org_id}/events/${seed.door_event}/attendees`, seed.owner, 'attendee list (big event)');
}

export function handleSummary(data) {
  const out = { thresholds_failed: [], metrics: {} };
  for (const [name, m] of Object.entries(data.metrics)) {
    if (m.type === 'trend' && (name.includes('{') || name.endsWith('_ms'))) out.metrics[name] = m.values;
    if (m.type === 'counter') out.metrics[name] = m.values.count;
    for (const [t, v] of Object.entries(m.thresholds || {})) if (!v.ok) out.thresholds_failed.push(`${name}: ${t}`);
  }
  out.metrics.http_reqs = data.metrics.http_reqs?.values?.count;
  out.metrics.checks = data.metrics.checks?.values;
  return { stdout: `SUMMARY ${JSON.stringify(out)}\n` };
}
