// Times one event cancellation on an event with 2,000 paid orders, and whether
// other requests stall meanwhile. Not a plan scenario; asked for by the lead.
// Before and during the cancel, 10 background loops read the public event list,
// read another event and place orders on another event of the same org.
// Pass: the cancel answers 200 and every order ends refunded with its refund
// entry; the report gives the cancel's duration and the background latency.
import { api, buy, ledger, listAll, order, percentile, registerUsers, requireRoutes, setupEvent, finish, show, sleep } from '../lib.mjs';

const ID = 'cancel-timing';
const ZERO = '00000000-0000-4000-8000-000000000000';
const ORDERS = Number(process.env.CANCEL_ORDERS || 2000);
await requireRoutes(ID, [['POST', `/api/orgs/${ZERO}/events/${ZERO}/cancel`], ['GET', `/api/orgs/${ZERO}/ledger`]]);

const [owner] = await registerUsers(1);
const buyers = await registerUsers(40, 16);
const target = await setupEvent(owner, [{ quantity: ORDERS, price_cents: 3000, max_per_order: 1 }]);
const other = await setupEvent(owner, [{ quantity: 1000000, price_cents: 1000 }]);

let next = 0;
await Promise.all(buyers.map(async (b) => {
  while (next < ORDERS) {
    next++;
    await buy(b.token, target.event.id, target.ticketTypes[0].id, 1);
  }
}));
console.log(`${ORDERS} paid orders placed`);

const samples = [];
let phase = 'before';
let stop = false;
const loops = Array.from({ length: 10 }, (_, i) => (async () => {
  while (!stop) {
    const k = i % 3;
    const res = k === 0 ? await api('GET', '/api/events')
      : k === 1 ? await api('GET', `/api/events/${other.event.id}`)
      : await order(buyers[i].token, other.event.id, [{ ticket_type_id: other.ticketTypes[0].id, quantity: 1 }]);
    samples.push({ phase, ms: res.ms, status: res.status, kind: ['list', 'detail', 'order'][k] });
  }
})());
await sleep(5000);
phase = 'during';
const started = performance.now();
const cancel = await api('POST', `/api/orgs/${owner.org.id}/events/${target.event.id}/cancel`, { token: owner.token, timeoutMs: 300000 });
const cancelMs = Math.round(performance.now() - started);
phase = 'after';
await sleep(3000);
stop = true;
await Promise.all(loops);

const stat = (p) => {
  const s = samples.filter((x) => x.phase === p);
  const ms = s.map((x) => x.ms);
  return { requests: s.length, p50: percentile(ms, 50), p95: percentile(ms, 95), max: Math.round(Math.max(...ms)), errors_5xx: s.filter((x) => x.status >= 500 || x.status === 0).length };
};
const orders = (await listAll(owner.token, `/api/orgs/${owner.org.id}/orders`)).filter((o) => o.event_id === target.event.id);
const notRefunded = orders.filter((o) => o.status !== 'refunded').length;
const { entries, summary } = await ledger(owner.token, owner.org.id);
const refundEntries = entries.filter((e) => e.type === 'refund' && orders.some((o) => o.id === e.order_id)).length;
const repro = [];
if (cancel.status !== 200) repro.push(show(cancel));
if (notRefunded) repro.push(`${notRefunded} of ${orders.length} orders of the cancelled event are not refunded`);
if (refundEntries !== ORDERS) repro.push(`${refundEntries} refund entries for ${ORDERS} paid orders`);
finish({
  id: ID,
  status: repro.length ? 'fail' : 'pass',
  rounds: 1,
  bad_rounds: repro.length ? 1 : 0,
  numbers: { cancel_ms: cancelMs, cancel_status: cancel.status, before: stat('before'), during: stat('during'), after: stat('after'), refund_entries: refundEntries, summary },
  repro,
});
