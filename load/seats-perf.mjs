// Reserved-seat performance runs, P1 to P4, as closed-loop Node clients
// (no think time), ramping to CLIENTS over RAMP_S seconds, then STEADY_S
// seconds at CLIENTS. Latency counts every request in the run, ramp included,
// as the k6 house scenarios do.
//
//   BASE_URL=http://localhost:8191 node load/seats-perf.mjs P1
//
// P1  seat map of a 5,000-seat type, paged through (limit 100, next_cursor).
// P2  seat orders on 5,000-seat types: 1 to 2 seats each, about half paid,
//     the other half cancelled (seats are drawn from a shared shuffled list,
//     so most orders succeed; a new 5,000-seat event is added when one runs low).
// P3  public event detail of an event whose 5,000-seat type is partly held and sold.
// P4  unseated order creation, quantity 1, fresh idempotency keys, on large
//     stock: the method of load/k6/p7.js, for comparison with its figure.
// Pass: p95 under 500 ms (P1 to P3) and no 5xx or lost responses.

import { randomUUID } from 'node:crypto';
import { api, CARD_OK, createEvent, createOrg, createTicketType, percentile, publish, registerUsers, tally } from './lib.mjs';
import { seatLabels, seatOrder, setupSeated } from './seats-lib.mjs';

const WHICH = process.argv[2];
const CLIENTS = Number(process.env.CLIENTS || 50);
const RAMP_S = Number(process.env.RAMP_S || 10);
const STEADY_S = Number(process.env.STEADY_S || 45);
const LIMIT_MS = 500;
// P2 only: how many seated events the orders are spread over, and the seats
// of each. The default (2 events of 5,000 seats) puts all 50 clients on two
// ticket types. EVENTS=100 SEATS=500 spreads them as the spec's performance
// rule does ("an org with 100 events"). Added by the seats builder after the
// load pass, to measure the rule as the spec words it.
const EVENTS = Number(process.env.EVENTS || 2);
const SEATS = Number(process.env.SEATS || 5000);

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

async function run(step) {
  const lat = [];
  const t = {};
  let fives = 0;
  let unexpected = 0;
  // `want` is the status this request must have for the run to count.
  const record = (r, keep = true, want = null) => {
    if (keep) lat.push(r.ms);
    if (want !== null && r.status !== want) unexpected++;
    const k = tally([r]);
    for (const [kk, v] of Object.entries(k)) t[kk] = (t[kk] || 0) + v;
    if (r.status >= 500 || r.status === 0) fives++;
    return r;
  };
  const end = Date.now() + (RAMP_S + STEADY_S) * 1000;
  let stopped = false;
  const clients = Array.from({ length: CLIENTS }, async (_, i) => {
    await new Promise((r) => setTimeout(r, (RAMP_S * 1000 * i) / CLIENTS));
    while (Date.now() < end && !stopped) {
      const more = await step(i, record);
      if (more === false) { stopped = true; break; }
    }
  });
  const started = Date.now();
  await Promise.all(clients);
  const secs = (Date.now() - started) / 1000;
  return { requests: lat.length, seconds: Math.round(secs), rps: Math.round(lat.length / secs), p50: percentile(lat, 50), p95: percentile(lat, 95), p99: percentile(lat, 99), max: Math.round(lat.reduce((a, b) => Math.max(a, b), 0)), server_errors: fives, unexpected, responses: t, early_stop: stopped };
}

const out = { id: `SEATS-${WHICH}`, clients: CLIENTS, ramp_s: RAMP_S, steady_s: STEADY_S };

if (WHICH === 'P1') {
  const [owner] = await registerUsers(1);
  const { event, tt } = await setupSeated(owner, seatLabels(5000));
  const base = `/api/events/${event.id}/ticket-types/${tt.id}/seats?limit=100`;
  const cursors = Array(CLIENTS).fill(null);
  out.result = await run(async (i, record) => {
    const r = record(await api('GET', `${base}${cursors[i] ? `&cursor=${encodeURIComponent(cursors[i])}` : ''}`), true, 200);
    cursors[i] = r.status === 200 ? r.body.next_cursor : null;
  });
} else if (WHICH === 'P2') {
  const [owner] = await registerUsers(1);
  const buyers = await registerUsers(50, 16);
  const pool = [];
  const perfOrg = await createOrg(owner.token);
  let adding = null;
  async function addEvent() {
    const labels = seatLabels(SEATS);
    // Every event in one org, as the spec's performance rule has it
    // ("an org with 100 events"). The first version made an org per event.
    const s = await setupSeated(owner, labels, { org: perfOrg });
    pool.push({ ...s, free: shuffle([...labels]) });
  }
  for (let k = 0; k < EVENTS; k += 10) {
    await Promise.all(Array.from({ length: Math.min(10, EVENTS - k) }, () => addEvent()));
  }
  // SEED_ORDERS paid orders of two seats are made before any timing, so the
  // org already holds tickets and ledger entries when the run starts (the
  // spec measures on an org with 10,000 tickets and 5,000 ledger entries:
  // SEED_ORDERS=5000). The run stops if the seed did not all succeed.
  const SEED = Number(process.env.SEED_ORDERS || 0);
  if (SEED > 0) {
    let next = 0;
    let seeded = 0;
    await Promise.all(Array.from({ length: 25 }, async () => {
      while (next < SEED) {
        const k = next++;
        const ev = pool[k % pool.length];
        const b = buyers[k % buyers.length];
        const o = await seatOrder(b.token, ev.event.id, ev.tt.id, ev.free.splice(0, 2));
        if (o.status !== 201) continue;
        const p = await api('POST', `/api/orders/${o.body.order.id}/pay`, { token: b.token, body: { card_number: CARD_OK } });
        if (p.status === 200) seeded++;
      }
    }));
    if (seeded !== SEED) { console.log(`RESULT ${JSON.stringify({ ...out, status: 'fail', note: `only ${seeded} of ${SEED} seed orders were paid` })}`); process.exit(1); }
    out.setup = `before timing the org held ${pool.length} events, ${seeded} paid orders, ${seeded * 2} tickets and ${seeded} ledger entries`;
  }
  const counts = { paid: 0, cancelled: 0 };
  out.result = await run(async (i, record) => {
    const live = pool.filter((p) => p.free.length > 2);
    if (live.length < 2 && !adding) adding = addEvent().finally(() => { adding = null; });
    if (!live.length) { await adding; return; }
    const ev = live[Math.floor(Math.random() * live.length)];
    const seats = ev.free.splice(0, 1 + Math.floor(Math.random() * 2));
    const b = buyers[i % buyers.length];
    const r = record(await seatOrder(b.token, ev.event.id, ev.tt.id, seats), true, 201);
    if (r.status !== 201) return;
    if (Math.random() < 0.5) { record(await api('POST', `/api/orders/${r.body.order.id}/pay`, { token: b.token, body: { card_number: CARD_OK } }), false, 200); counts.paid++; }
    else { record(await api('POST', `/api/orders/${r.body.order.id}/cancel`, { token: b.token }), false, 200); counts.cancelled++; }
  });
  out.note = `latency is order creation only; ${counts.paid} orders paid and ${counts.cancelled} cancelled alongside (their statuses are in responses); ${pool.length} events of ${SEATS} seats used`;
} else if (WHICH === 'P3') {
  const [owner] = await registerUsers(1);
  const buyers = await registerUsers(20, 10);
  const labels = seatLabels(5000);
  const { event, tt } = await setupSeated(owner, labels);
  const order = shuffle([...labels]);
  // 200 orders of 10 seats: 2,000 seats, half paid (sold), half left pending (held).
  let n = 0;
  await Promise.all(buyers.map(async (b) => {
    while (n < 200) {
      const k = n++;
      const r = await seatOrder(b.token, event.id, tt.id, order.slice(k * 10, k * 10 + 10));
      if (r.status === 201 && k % 2 === 0) await api('POST', `/api/orders/${r.body.order.id}/pay`, { token: b.token, body: { card_number: CARD_OK } });
    }
  }));
  const before = await api('GET', `/api/events/${event.id}`);
  out.setup = `remaining before the run: ${before.body?.ticket_types?.[0]?.remaining} of 5000 (about 1,000 sold and 1,000 held)`;
  // The run is about an event with 1,000 seats sold and 1,000 held: without that it measures something else.
  if (before.body?.ticket_types?.[0]?.remaining !== 3000) { console.log(`RESULT ${JSON.stringify({ ...out, status: 'fail', note: 'the setup did not leave 3,000 of 5,000 seats remaining' })}`); process.exit(1); }
  out.result = await run(async (i, record) => { record(await api('GET', `/api/events/${event.id}`), true, 200); });
} else if (WHICH === 'P4') {
  const [owner] = await registerUsers(1);
  const buyers = await registerUsers(50, 16);
  const org = await createOrg(owner.token);
  const events = [];
  for (let k = 0; k < 10; k++) {
    const ev = await createEvent(owner.token, org.id);
    const tt = await createTicketType(owner.token, org.id, ev.id, { name: 'General Admission', quantity: 1000000, price_cents: 2500 });
    await publish(owner.token, org.id, ev.id);
    events.push({ id: ev.id, tt: tt.id });
  }
  out.result = await run(async (i, record) => {
    const ev = events[Math.floor(Math.random() * events.length)];
    const b = buyers[Math.floor(Math.random() * buyers.length)];
    record(await api('POST', `/api/events/${ev.id}/orders`, { token: b.token, body: { items: [{ ticket_type_id: ev.tt, quantity: 1 }] }, headers: { 'idempotency-key': randomUUID() } }), true, 201);
  });
} else {
  console.log('usage: node load/seats-perf.mjs P1|P2|P3|P4');
  process.exit(2);
}

const r = out.result;
// A run only counts when every request did what the scenario is about: each
// order answered 201, each payment, cancellation and read 200 (`unexpected`
// counts the others, each checked against its own status). Fast 4xx answers
// are not a pass.
out.status = r.server_errors === 0 && r.unexpected === 0 && r.requests > 0 && (WHICH === 'P4' || r.p95 < LIMIT_MS) ? 'pass' : 'fail';
if (r.unexpected > 0) out.note = `${out.note ? `${out.note}; ` : ''}${r.unexpected} requests did not get their expected status`;
console.log(`RESULT ${JSON.stringify(out)}`);
process.exit(out.status === 'pass' ? 0 : 1);
