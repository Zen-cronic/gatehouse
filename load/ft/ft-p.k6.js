// FT-P1 and FT-P2 for k6 (grafana/k6 image, script on stdin). Ids and tokens
// arrive in the SEED_JSON environment variable from load/ft/ft-perf.mjs; none is
// written to disk.
//   SCENARIO=P1 MODE=fee|plain : create an order (1 ticket, fresh key) then pay it
//   SCENARIO=P2 ROLE=owner|lead : GET /api/orgs/{orgId}/ledger with its summary
// Thresholds (fixed before the run): p95 under 500 ms per request kind, every
// answer 2xx, no 5xx. The 25% comparisons are computed by ft-perf.mjs.
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';

const BASE = (__ENV.BASE_URL || 'http://host.docker.internal:8189').replace(/\/$/, '');
const seed = JSON.parse(__ENV.SEED_JSON);
const SCENARIO = __ENV.SCENARIO;

const createT = new Trend('ft_create', true);
const payT = new Trend('ft_pay', true);
const ledgerT = new Trend('ft_ledger', true);
const non2xx = new Rate('ft_non_2xx');
const serverErrors = new Counter('ft_server_errors');
const CODES = ['400', '401', '402', '403', '404', '409', '429', '5xx', '0'];
const statusCounters = Object.fromEntries(CODES.map((c) => [c, new Counter(`ft_status_${c}`)]));

const thresholds = SCENARIO === 'P1'
  ? { ft_create: ['p(95)<500'], ft_pay: ['p(95)<500'], ft_non_2xx: ['rate==0'], ft_server_errors: ['count==0'] }
  : { ft_ledger: ['p(95)<500'], ft_non_2xx: ['rate==0'], ft_server_errors: ['count==0'] };

export const options = {
  scenarios: { main: { executor: 'ramping-vus', startVUs: 0, stages: [{ duration: '10s', target: 50 }, { duration: '60s', target: 50 }], gracefulRampDown: '5s' } },
  thresholds,
  summaryTrendStats: ['count', 'med', 'p(95)', 'p(99)', 'max'],
};

const pick = (l) => l[Math.floor(Math.random() * l.length)];
function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
function record(res, trend) {
  const steady = Date.now() - exec.scenario.startTime > 10000; // after the 10 s ramp
  if (steady) trend.add(res.timings.duration);
  non2xx.add(res.status < 200 || res.status >= 300);
  if (res.status >= 500 || res.status === 0) serverErrors.add(1);
  const k = res.status >= 500 ? '5xx' : String(res.status);
  if (statusCounters[k]) statusCounters[k].add(1);
}

export default function () {
  if (SCENARIO === 'P1') {
    const ev = pick(__ENV.MODE === 'fee' ? seed.fee_events : seed.plain_events);
    const buyer = pick(seed.buyers);
    const h = { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer}` };
    const o = http.post(`${BASE}/api/events/${ev.id}/orders`, JSON.stringify({ items: [{ ticket_type_id: pick(ev.tts), quantity: 1 }] }), { headers: { ...h, 'Idempotency-Key': uuid() } });
    record(o, createT);
    check(o, { 'create 201': (r) => r.status === 201 });
    if (o.status !== 201) return;
    const body = o.json();
    if (body.order.status !== 'pending') return;
    const p = http.post(`${BASE}/api/orders/${body.order.id}/pay`, JSON.stringify({ card_number: '4242424242424242' }), { headers: h });
    record(p, payT);
    check(p, { 'pay 200': (r) => r.status === 200 });
  } else {
    const token = __ENV.ROLE === 'lead' ? seed.lead : seed.owner;
    const res = http.get(`${BASE}/api/orgs/${seed.ledger_org}/ledger`, { headers: { Authorization: `Bearer ${token}` } });
    record(res, ledgerT);
    check(res, { 'ledger 200': (r) => r.status === 200 && r.json().summary && r.json().summary.fees_cents !== undefined });
  }
}

export function handleSummary(data) {
  const pick2 = (m) => (data.metrics[m] ? data.metrics[m].values : null);
  const out = {
    create: pick2('ft_create'), pay: pick2('ft_pay'), ledger: pick2('ft_ledger'),
    non_2xx: pick2('ft_non_2xx'), server_errors: pick2('ft_server_errors'), http_reqs: pick2('http_reqs'),
    statuses: Object.fromEntries(CODES.map((c) => [c, data.metrics[`ft_status_${c}`] ? data.metrics[`ft_status_${c}`].values.count : 0]).filter(([, v]) => v)),
    thresholds_failed: Object.entries(data.metrics).filter(([, m]) => m.thresholds && Object.values(m.thresholds).some((t) => !t.ok)).map(([k]) => k),
  };
  return { stdout: `\nFTRESULT ${JSON.stringify(out)}\n` };
}
