// FT-S3: limits and number handling for fee_cents and tax_rate_bps, the
// largest order, and rounding at .5 boundaries.
//
//   BASE_URL=http://localhost:8189 node security/ft-s3-limits.mjs
//
// Expects 400 for every value out of range or of the wrong type, in well
// under a second, never a 5xx; values in range stored exactly; no amount
// negative or short of digits.

import {
  CARD_OK, api, createEvent, createOrg, createTicketType, expectedTax, order, publish, readLedger, refund,
  registerUser, reporter, uniq,
} from './ft-lib.mjs';

const r = reporter('FT-S3 limits and numbers');
const SLOW_MS = 500;

const owner = await registerUser('Ines Carvalho');
const buyer = await registerUser('Tomasz Wojcik');
const org = await createOrg(owner, 'Granite Arena');
const event = await createEvent(owner.token, org.id, { tax_rate_bps: 0 });
const tt = await createTicketType(owner.token, org.id, event.id, { price_cents: 100, fee_cents: 0 });
const evPath = `/api/orgs/${org.id}/events/${event.id}`;
const ttPath = `${evPath}/ticket-types/${tt.id}`;

// Raw JSON literals, so exponents, -0 and 400-digit numbers reach the server as typed.
const digits400 = '9'.repeat(400);
const bad = [
  ['-1', '-1'], ['above limit', null], ['decimal 1.5', '1.5'], ['string "100"', '"100"'], ['null', 'null'],
  ['true', 'true'], ['false', 'false'], ['400-digit number', digits400], ['-400-digit number', `-${digits400}`],
  ['1e400', '1e400'], ['1e20', '1e20'], ['array [1]', '[1]'], ['object {}', '{}'], ['2^53', '9007199254740992'],
  ['0.1e1 (=1, valid)', null], ['-1e-400', null],
];
const limits = { fee_cents: 100_000_000, tax_rate_bps: 2_500 };

for (const field of ['fee_cents', 'tax_rate_bps']) {
  const path = field === 'fee_cents' ? ttPath : evPath;
  const createPath = field === 'fee_cents' ? `${evPath}/ticket-types` : `/api/orgs/${org.id}/events`;
  const createPrefix = field === 'fee_cents'
    ? '{"name":"Probe","price_cents":100,"quantity":5,"fee_cents":'
    : '{"title":"Probe","timezone":"America/Toronto","starts_at_local":"2027-06-01T10:00","ends_at_local":"2027-06-01T12:00","tax_rate_bps":';
  const cases = bad.filter(([, lit]) => lit !== null).concat([['above limit', String(limits[field] + 1)]]);
  for (const [label, lit] of cases) {
    for (const [mode, p, raw] of [['PATCH', path, `{"${field}":${lit}}`], ['POST', createPath, `${createPrefix}${lit}}`]]) {
      const res = await api(mode, p, { token: owner.token, rawBody: raw });
      const ok = res.status === 400 && res.ms < SLOW_MS;
      r.check(`${field} ${label} (${mode})`, ok, `status ${res.status} ${res.body?.error?.code ?? ''} in ${res.ms.toFixed(0)} ms`);
    }
  }
  // Values that are valid JSON integers: exact limit, 0, -0, 1e3, 2.5e3, 1.0
  const valid = field === 'fee_cents'
    ? [['limit', '100000000', 100_000_000], ['0', '0', 0], ['-0', '-0', 0], ['1e3', '1e3', 1000], ['1.0', '1.0', 1], ['1e8', '1e8', 100_000_000]]
    : [['limit', '2500', 2500], ['0', '0', 0], ['-0', '-0', 0], ['1e3', '1e3', 1000], ['2.5e3', '2.5e3', 2500], ['1.0', '1.0', 1]];
  for (const [label, lit, stored] of valid) {
    const res = await api('PATCH', path, { token: owner.token, rawBody: `{"${field}":${lit}}` });
    const obj = field === 'fee_cents' ? res.body?.ticket_type : res.body?.event;
    const got = obj?.[field];
    const ok = res.status === 200 && got === stored && !Object.is(got, -0) && !res.text.includes(`"${field}":-0`);
    r.check(`${field} ${label} stored as ${stored}`, ok, `status ${res.status} got ${JSON.stringify(got)}`);
  }
}

// A value in range is stored exactly; nothing silently clamps.
const after = await api('GET', evPath, { token: owner.token });
r.check('detail after probes shows in-range values only',
  after.body.event.tax_rate_bps >= 0 && after.body.event.tax_rate_bps <= 2500 && after.body.ticket_types.every((t) => t.fee_cents >= 0 && t.fee_cents <= 100_000_000));

// Rounding at .5 boundaries: one ticket type per case, quantity 3 so per-ticket rounding shows.
const roundEvent = async (bps) => {
  const ev = await createEvent(owner.token, org.id, { tax_rate_bps: bps });
  return ev;
};
const cases = [
  // [price, fee, bps]  exact value of (price+fee)*bps/10000
  [5, 0, 1000],       // 0.5  -> 1
  [15, 0, 1000],      // 1.5  -> 2
  [25, 0, 1000],      // 2.5  -> 3
  [2, 0, 2500],       // 0.5  -> 1
  [1, 1, 2500],       // 0.5  -> 1
  [3, 0, 2500],       // 0.75 -> 1
  [1, 0, 2500],       // 0.25 -> 0
  [0, 2, 2500],       // fee only, 0.5 -> 1
  [4999, 0, 1],       // 0.4999 -> 0
  [5000, 0, 1],       // 0.5  -> 1
  [5001, 0, 1],       // 0.5001 -> 1
  [15000, 0, 1],      // 1.5 -> 2
  [99_999_999, 1, 2500], // 25,000,000 exactly
  [100_000_000, 99_999_999, 2499], // big odd
  [1, 0, 0],          // no tax
  [0, 0, 1300],       // free
  [0, 1, 1],          // tiny fee, 0.0001 -> 0; not free
];
for (const [price, fee, bps] of cases) {
  const ev = await roundEvent(bps);
  const t = await createTicketType(owner.token, org.id, ev.id, { price_cents: price, fee_cents: fee, quantity: 10, max_per_order: 10 });
  await publish(owner.token, org.id, ev.id);
  const res = await order(buyer, ev.id, [{ ticket_type_id: t.id, quantity: 3 }]);
  const unitTax = expectedTax(price, fee, bps);
  const exp = { subtotal_cents: 3 * price, fees_cents: 3 * fee, tax_cents: 3 * unitTax, total_cents: 3 * (price + fee + unitTax) };
  const o = res.body?.order ?? {};
  const free = exp.total_cents === 0;
  const ok = res.status === 201 && Object.entries(exp).every(([k, v]) => o[k] === v) && o.status === (free ? 'paid' : 'pending');
  r.check(`round price ${price} fee ${fee} rate ${bps}: tax/ticket ${unitTax}`, ok, `status ${res.status} got ${JSON.stringify({ s: o.subtotal_cents, f: o.fees_cents, t: o.tax_cents, tot: o.total_cents, st: o.status })}`);
  if (res.status === 201 && !free) {
    const paid = await api('POST', `/api/orders/${o.id}/pay`, { token: buyer.token, body: { card_number: CARD_OK } });
    const tk = paid.body?.tickets ?? [];
    r.check(`round price ${price} fee ${fee} rate ${bps}: tickets carry tax ${unitTax}`, paid.status === 200 && tk.length === 3 && tk.every((x) => x.tax_cents === unitTax && x.fee_cents === fee && x.price_paid_cents === price), `status ${paid.status}`);
  }
}

// The largest order: 10 ticket types at the highest price, fee and rate, 1,000 each = 10,000 tickets.
const big = await createEvent(owner.token, org.id, { title: 'Stadium Night', tax_rate_bps: 2500 });
const types = [];
for (let i = 0; i < 11; i += 1) {
  types.push(await createTicketType(owner.token, org.id, big.id, { name: `Tier ${i}`, price_cents: 100_000_000, fee_cents: 100_000_000, quantity: 1000, max_per_order: 1000 }));
}
await publish(owner.token, org.id, big.id);
const perTicket = 100_000_000 + 100_000_000 + expectedTax(100_000_000, 100_000_000, 2500); // 250,000,000
const tooMany = await order(buyer, big.id, types.map((t) => ({ ticket_type_id: t.id, quantity: 1000 })));
r.check('11,000 tickets in one order is a 4xx', tooMany.status === 400 && tooMany.ms < SLOW_MS * 4, `status ${tooMany.status} in ${tooMany.ms.toFixed(0)} ms`);
const overMax = await order(buyer, big.id, [{ ticket_type_id: types[0].id, quantity: 1001 }]);
r.check('1,001 of one type is 400 max_per_order_exceeded', overMax.status === 400 && overMax.body?.error?.code === 'max_per_order_exceeded', `status ${overMax.status}`);
const hugeQty = await api('POST', `/api/events/${big.id}/orders`, { token: buyer.token, headers: { 'idempotency-key': uniq('k') }, rawBody: `{"items":[{"ticket_type_id":"${types[0].id}","quantity":${digits400}}]}` });
r.check('quantity of 400 digits is a 4xx', hugeQty.status >= 400 && hugeQty.status < 500, `status ${hugeQty.status}`);

const maxRes = await order(buyer, big.id, types.slice(0, 10).map((t) => ({ ticket_type_id: t.id, quantity: 1000 })));
const mo = maxRes.body?.order;
const expTotal = 10_000 * perTicket; // 2,500,000,000,000
r.check('max order created', maxRes.status === 201, `status ${maxRes.status} ${maxRes.body?.error?.code ?? ''} in ${maxRes.ms.toFixed(0)} ms`);
if (maxRes.status === 201) {
  r.check('max order total exact (2,500,000,000,000)', mo.total_cents === expTotal && mo.subtotal_cents === 1e12 && mo.fees_cents === 1e12 && mo.tax_cents === 5e11,
    JSON.stringify({ s: mo.subtotal_cents, f: mo.fees_cents, t: mo.tax_cents, tot: mo.total_cents }));
  const paid = await api('POST', `/api/orders/${mo.id}/pay`, { token: buyer.token, body: { card_number: CARD_OK } });
  r.check('max order paid', paid.status === 200 && paid.body.tickets.length === 10_000, `status ${paid.status} in ${paid.ms.toFixed(0)} ms`);
  if (paid.status === 200) {
    const tk = paid.body.tickets;
    r.check('every max ticket: 1e8 + 1e8 + 5e7', tk.every((x) => x.price_paid_cents === 1e8 && x.fee_cents === 1e8 && x.tax_cents === 5e7));
    let led = await readLedger(owner.token, org.id);
    const payEntry = led.items.find((e) => e.order_id === mo.id && e.type === 'payment');
    r.check('payment entry is the exact max total', payEntry?.amount_cents === expTotal, `${payEntry?.amount_cents}`);
    // Refund 5,000 tickets in one request: price + tax back, fee kept.
    const half = tk.slice(0, 5000).map((x) => x.id);
    const rf = await refund(owner, org.id, mo.id, half);
    r.check('refund of 5,000 max tickets', rf.status === 201 && rf.body.refund.amount_cents === 5000 * (1e8 + 5e7), `status ${rf.status} amount ${rf.body?.refund?.amount_cents} in ${rf.ms.toFixed(0)} ms`);
    // Cancel the event: remaining 5,000 get price + fee + tax back.
    const cx = await api('POST', `/api/orgs/${org.id}/events/${big.id}/cancel`, { token: owner.token });
    r.check('cancel of the max event', cx.status === 200, `status ${cx.status} in ${cx.ms.toFixed(0)} ms`);
    led = await readLedger(owner.token, org.id);
    const refunds = led.items.filter((e) => e.order_id === mo.id && e.type === 'refund').map((e) => e.amount_cents);
    const expRefunds = [5000 * (1e8 + 5e7), 5000 * perTicket];
    r.check('refund entries of the max order exact', refunds.length === 2 && refunds[0] === expRefunds[0] && refunds[1] === expRefunds[1], JSON.stringify(refunds));
    const s = led.summary;
    r.check('summary values non-negative and net = gross - refunded',
      Object.values(s).every((v) => Number.isSafeInteger(v) && v >= 0) && s.net_cents === s.gross_cents - s.refunded_cents, JSON.stringify(s));
  }
}

r.finish();
