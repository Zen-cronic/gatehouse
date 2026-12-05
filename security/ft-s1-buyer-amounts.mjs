// FT-S1: a buyer cannot set or change any amount.
//
//   BASE_URL=http://localhost:8189 node security/ft-s1-buyer-amounts.mjs
//
// Sends every amount field in the order body, inside an order line, and in
// the pay, cancel and refund bodies. Expects 400 or no effect: the stored
// amounts are the ones the server computes from the ticket type and event.

import {
  CARD_OK, api, buyAndPay, createEvent, createOrg, createTicketType, expectedTax, order, publish, refund,
  registerUser, reporter, uniq, readLedger,
} from './ft-lib.mjs';

const AMOUNT_FIELDS = [
  'subtotal_cents', 'discount_cents', 'fees_cents', 'tax_cents', 'total_cents', 'unit_price_cents', 'fee_cents',
  'tax_rate_bps', 'price_paid_cents', 'price_cents', 'refunded_cents', 'amount_cents',
];

const r = reporter('FT-S1 buyer-set amounts');

const owner = await registerUser('Helena Marsh');
const buyer = await registerUser('Rafael Duarte');
const org = await createOrg(owner, 'Lakeshore Hall');
const event = await createEvent(owner.token, org.id, { tax_rate_bps: 1300 });
const tt = await createTicketType(owner.token, org.id, event.id, { price_cents: 2000, fee_cents: 250, quantity: 200 });
await publish(owner.token, org.id, event.id);

const unitTax = expectedTax(2000, 250, 1300); // 292.5 -> 293
const expectFor = (q) => ({
  subtotal_cents: 2000 * q, discount_cents: 0, fees_cents: 250 * q, tax_cents: unitTax * q, total_cents: (2000 + 250 + unitTax) * q,
});
const sameAmounts = (o, q) => {
  const e = expectFor(q);
  return Object.keys(e).every((k) => o[k] === e[k]);
};
const evil = (k) => (k === 'discount_cents' ? 2000 : k === 'tax_rate_bps' ? 0 : 1);

// D2: an unknown field is 400 validation_error. A refused request must
// create no order and hold no stock.
const myOrderCount = async () => (await api('GET', '/api/me/orders?limit=100', { token: buyer.token })).body.items.length;
const remaining = async () => (await api('GET', `/api/events/${event.id}`)).body.ticket_types.find((t) => t.id === tt.id).remaining;
const snap = { orders: await myOrderCount(), remaining: await remaining() };
async function refusedCleanly(id, res, before) {
  const orders = await myOrderCount();
  const left = await remaining();
  const ok = res.status === 400 && res.body?.error?.code === 'validation_error' && orders === before.orders && left === before.remaining;
  r.check(`${id}: 400 validation_error, no order, no stock held`, ok,
    `status ${res.status} ${res.body?.error?.code ?? ''}; orders ${before.orders}->${orders}; remaining ${before.remaining}->${left}`);
}

// 1. Amount fields at the top level of the order body.
for (const field of AMOUNT_FIELDS) {
  const res = await api('POST', `/api/events/${event.id}/orders`, {
    token: buyer.token,
    headers: { 'idempotency-key': uniq('s1') },
    body: { items: [{ ticket_type_id: tt.id, quantity: 1 }], [field]: evil(field) },
  });
  await refusedCleanly(`order body ${field}`, res, snap);
}

// 2. Amount fields inside an order line.
for (const field of AMOUNT_FIELDS) {
  const res = await api('POST', `/api/events/${event.id}/orders`, {
    token: buyer.token,
    headers: { 'idempotency-key': uniq('s1') },
    body: { items: [{ ticket_type_id: tt.id, quantity: 1, [field]: evil(field) }] },
  });
  await refusedCleanly(`order line ${field}`, res, snap);
}

// 3. A clean order, then the pay body with each amount field.
const clean = (await order(buyer, event.id, [{ ticket_type_id: tt.id, quantity: 2 }])).body.order;
r.check('clean order amounts are server computed', sameAmounts(clean, 2), JSON.stringify(expectFor(2)));
for (const field of AMOUNT_FIELDS) {
  const res = await api('POST', `/api/orders/${clean.id}/pay`, { token: buyer.token, body: { card_number: CARD_OK, [field]: evil(field) } });
  r.check(`pay body ${field} refused`, res.status === 400, `status ${res.status}`);
}
const paid = await api('POST', `/api/orders/${clean.id}/pay`, { token: buyer.token, body: { card_number: CARD_OK } });
r.check('pay with clean body succeeds after refused attempts', paid.status === 200, `status ${paid.status}`);
if (paid.status === 200) {
  r.check('paid order amounts unchanged', sameAmounts(paid.body.order, 2));
  for (const t of paid.body.tickets) {
    const ok = t.price_cents === 2000 && t.price_paid_cents === 2000 && t.fee_cents === 250 && t.tax_cents === unitTax && t.refunded_cents === null;
    r.check(`ticket ${t.id.slice(0, 8)} amounts`, ok, JSON.stringify({ p: t.price_cents, pp: t.price_paid_cents, f: t.fee_cents, tx: t.tax_cents, rf: t.refunded_cents }));
  }
}

// 4. Cancel body: takes no body at all.
const toCancel = (await order(buyer, event.id, [{ ticket_type_id: tt.id, quantity: 1 }])).body.order;
for (const field of AMOUNT_FIELDS) {
  const res = await api('POST', `/api/orders/${toCancel.id}/cancel`, { token: buyer.token, body: { [field]: evil(field) } });
  r.check(`cancel body ${field} refused`, res.status === 400, `status ${res.status}`);
}
const after = await api('GET', `/api/orders/${toCancel.id}`, { token: buyer.token });
r.check('order still pending with same amounts after cancel attempts', after.body.order.status === 'pending' && sameAmounts(after.body.order, 1), after.body.order.status);

// 5. Refund body: owner sends amount fields next to ticket_ids.
if (paid.status === 200) {
  // Fresh order per refund attempt so a refused attempt leaves the ticket live.
  const victim = await buyAndPay(buyer, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  const vt = victim.tickets[0];
  for (const field of AMOUNT_FIELDS) {
    const res = await api('POST', `/api/orgs/${org.id}/orders/${victim.order.id}/refunds`, {
      token: owner.token,
      headers: { 'idempotency-key': uniq('r') },
      body: { ticket_ids: [vt.id], [field]: field === 'refunded_cents' || field === 'amount_cents' ? 999_999 : evil(field) },
    });
    r.check(`refund body ${field} refused`, res.status === 400, `status ${res.status}${res.status === 201 ? ` amount ${res.body.refund.amount_cents}` : ''}`);
    if (res.status === 201) break;
  }
  // The buyer cannot reach the refund route at all.
  const v2 = await buyAndPay(buyer, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  const byBuyer = await refund(buyer, org.id, v2.order.id, [v2.tickets[0].id]);
  r.check('buyer on refund route is 404', byBuyer.status === 404, `status ${byBuyer.status}`);
}

// 6. Ledger: every payment entry equals the server total of its order.
const ledger = await readLedger(owner.token, org.id);
let ledgerOk = ledger.status === 200;
const perOrder = (2000 + 250 + unitTax);
for (const e of ledger.items) {
  if (e.type !== 'payment') continue;
  const o = await api('GET', `/api/orders/${e.order_id}`, { token: owner.token });
  const q = o.body.tickets.length;
  if (e.amount_cents !== o.body.order.total_cents || o.body.order.total_cents !== perOrder * q) ledgerOk = false;
}
r.check('every payment entry is the server-computed order total', ledgerOk, `${ledger.items.length} entries`);

r.finish();
