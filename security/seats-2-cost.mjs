// Seats scenario 2: the cost of bad seat input.
//
//   5,001 seats, a label list of about 1 MB (many labels) and one label of
//   about 1 MB, on ticket type creation and in an order line.
//   Pass: each answered with a 4xx in under 100 ms (median of RUNS sends; the
//   worst is reported too). The stack is shared, so a slow median is re-run once
//   before it counts as a failure.
//
//   BASE_URL=http://localhost:8191 node security/seats-2-cost.mjs

import { fx, check, summary, show, seatedEvent, order, ttPath, api } from './seats-common.mjs';

const LIMIT_MS = 100;
const RUNS = 7;
const MB = 1_048_576;

const owner = await fx.registerUser();
const org = await fx.createOrg(owner.token, { name: 'Lakeshore Stage Company' });
const draft = await fx.createEvent(owner.token, org.id);
const { ev, tt } = await seatedEvent(['A1', 'A2', 'A3']);
const buyer = await fx.registerUser();

const seats5001 = Array.from({ length: 5001 }, (_, i) => `S${i}`);
const manyLabels = Array.from({ length: Math.floor(MB / 13) }, (_, i) => `R${String(i).padStart(8, '0')}`); // about 1 MB of JSON
const hugeLabel = ['A1', 'B'.repeat(MB - 64)];
const manyDupes = Array.from({ length: Math.floor(MB / 5) }, () => 'A1');

const create = (seats) => () => api('POST', ttPath(org, draft), { token: owner.token, body: { name: 'Stalls', price_cents: 100, seats } });
const line = (seats) => () => order(buyer.token, ev.id, [{ ticket_type_id: tt.id, seats }]);

async function measure(fn) {
  const times = [];
  let last;
  for (let i = 0; i < RUNS; i += 1) {
    let t0;
    for (let attempt = 0; ; attempt += 1) {
      t0 = process.hrtime.bigint();
      try {
        last = await fn();
        break;
      } catch (err) {
        if (attempt >= 2 || err?.cause?.code !== 'UND_ERR_SOCKET') throw err;
      }
    }
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
    if (last.status === 201 && last.body?.order) await api('POST', `/api/orders/${last.body.order.id}/cancel`, { token: buyer.token });
  }
  times.sort((a, b) => a - b);
  return { last, median: times[Math.floor(RUNS / 2)], worst: times[RUNS - 1] };
}

const cases = [
  ['create: 5,001 seats', create(seats5001)],
  ['create: ~1 MB list of many labels', create(manyLabels)],
  ['create: one ~1 MB label', create(hugeLabel)],
  ['create: ~1 MB of one repeated label', create(manyDupes)],
  ['order line: 5,001 seats', line(seats5001)],
  ['order line: ~1 MB list of many labels', line(manyLabels)],
  ['order line: one ~1 MB label', line(hugeLabel)],
  ['order line: ~1 MB of one repeated label', line(manyDupes)],
];

for (const [name, fn] of cases) {
  let m = await measure(fn);
  if (m.median >= LIMIT_MS) m = await measure(fn); // one re-run for noise
  const is4xx = m.last.status >= 400 && m.last.status < 500;
  check(
    `${name}: ${m.last.status} ${m.last.body?.error?.code ?? ''}, median ${m.median.toFixed(1)} ms, worst ${m.worst.toFixed(1)} ms`,
    is4xx && m.median < LIMIT_MS,
    show(m.last),
  );
}

// The 5,000 limit itself is accepted (a correct success, not a cost case).
{
  const res = await create(Array.from({ length: 5000 }, (_, i) => `S${i}`))();
  check('create: exactly 5,000 seats accepted', res.status === 201 && res.body.ticket_type.quantity === 5000, show(res));
}
summary('seats-2-cost');
