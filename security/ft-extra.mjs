// Fees and tax, other risks found while reading the code:
//   X1 an idempotent replay after the fee, price and tax rate change
//   X2 the amounts of a waitlist promotion (B3: current price, fee and rate)
//   X3 free vs not free (price 0 with a fee; price 0 with tax only)
//   X4 who can see amounts (other buyers, the public routes, ledger entry fields)
//   X5 price and fee edits racing order creation: every order matches one set
//
//   BASE_URL=http://localhost:8189 node security/ft-extra.mjs

import {
  CARD_OK, addMember, api, createEvent, createOrg, createTicketType, expectedTax, order, publish, readLedger,
  registerUser, reporter, uniq,
} from './ft-lib.mjs';

const r = reporter('FT extra');

const owner = await registerUser('Lena Kowalski');
const buyer = await registerUser('Andre Silva');
const buyer2 = await registerUser('Mei Tanaka');
const staff = await registerUser('Jonas Weber');
const org = await createOrg(owner, 'Maple Court Live');
await addMember(owner, org.id, staff, 'staff');

// X1. Replay after edits.
const ev = await createEvent(owner.token, org.id, { tax_rate_bps: 1000 });
const tt = await createTicketType(owner.token, org.id, ev.id, { price_cents: 1000, fee_cents: 100, quantity: 100 });
await publish(owner.token, org.id, ev.id);
const key = uniq('x1');
const first = await order(buyer, ev.id, [{ ticket_type_id: tt.id, quantity: 2 }], key);
const oldTotal = 2 * (1100 + expectedTax(1000, 100, 1000));
r.check('X1 original order total', first.status === 201 && first.body.order.total_cents === oldTotal, `${first.body?.order?.total_cents}`);
await api('PATCH', `/api/orgs/${org.id}/events/${ev.id}/ticket-types/${tt.id}`, { token: owner.token, body: { price_cents: 5000, fee_cents: 500 } });
await api('PATCH', `/api/orgs/${org.id}/events/${ev.id}`, { token: owner.token, body: { tax_rate_bps: 2000 } });
const replay = await order(buyer, ev.id, [{ ticket_type_id: tt.id, quantity: 2 }], key);
r.check('X1 replay after edits: same order, same amounts', replay.status === 201 && replay.body.order.id === first.body.order.id && replay.body.order.total_cents === oldTotal, `${replay.status} ${replay.body?.order?.total_cents}`);
const fresh = await order(buyer, ev.id, [{ ticket_type_id: tt.id, quantity: 2 }]);
const newTotal = 2 * (5500 + expectedTax(5000, 500, 2000));
r.check('X1 new key prices at the new values', fresh.body?.order?.total_cents === newTotal, `${fresh.body?.order?.total_cents} expected ${newTotal}`);
const paid = await api('POST', `/api/orders/${first.body.order.id}/pay`, { token: buyer.token, body: { card_number: CARD_OK } });
r.check('X1 paying the old order keeps the old amounts', paid.status === 200 && paid.body.order.total_cents === oldTotal && paid.body.tickets.every((t) => t.price_cents === 1000 && t.fee_cents === 100 && t.tax_cents === 110), `${paid.status}`);
const payEntry = (await readLedger(owner.token, org.id)).items.find((i) => i.order_id === first.body.order.id);
r.check('X1 payment entry is the old total', payEntry?.amount_cents === oldTotal, `${payEntry?.amount_cents}`);
// Replay of the pay call with a different key is not a thing; a second pay is 409.
const pay2 = await api('POST', `/api/orders/${first.body.order.id}/pay`, { token: buyer.token, body: { card_number: CARD_OK } });
r.check('X1 second pay is 409', pay2.status === 409, `${pay2.status}`);

// X2. Waitlist promotion amounts.
const ew = await createEvent(owner.token, org.id, { title: 'Tiny Room', tax_rate_bps: 500 });
const tw = await createTicketType(owner.token, org.id, ew.id, { price_cents: 3000, fee_cents: 200, quantity: 1 });
await publish(owner.token, org.id, ew.id);
const hold = await order(buyer, ew.id, [{ ticket_type_id: tw.id, quantity: 1 }]);
const join = await api('POST', `/api/events/${ew.id}/ticket-types/${tw.id}/waitlist`, { token: buyer2.token });
r.check('X2 second buyer joins the waitlist', join.status === 201, `${join.status}`);
await api('PATCH', `/api/orgs/${org.id}/events/${ew.id}/ticket-types/${tw.id}`, { token: owner.token, body: { price_cents: 4000, fee_cents: 400 } });
await api('PATCH', `/api/orgs/${org.id}/events/${ew.id}`, { token: owner.token, body: { tax_rate_bps: 1500 } });
await api('POST', `/api/orders/${hold.body.order.id}/cancel`, { token: buyer.token });
const mine = await api('GET', '/api/me/orders?limit=100', { token: buyer2.token });
const promo = mine.body.items.find((o) => o.event_id === ew.id);
const wtax = expectedTax(4000, 400, 1500);
r.check('X2 promoted order priced at current price, fee and rate', promo && promo.subtotal_cents === 4000 && promo.fees_cents === 400 && promo.tax_cents === wtax && promo.total_cents === 4400 + wtax && promo.status === 'pending', JSON.stringify(promo && { s: promo.subtotal_cents, f: promo.fees_cents, t: promo.tax_cents, tot: promo.total_cents, st: promo.status }));
if (promo) {
  const pp = await api('POST', `/api/orders/${promo.id}/pay`, { token: buyer2.token, body: { card_number: CARD_OK } });
  r.check('X2 promoted order pays with its stored amounts', pp.status === 200 && pp.body.tickets[0].tax_cents === wtax && pp.body.tickets[0].fee_cents === 400, `${pp.status}`);
}

// X3. Free or not.
const ef = await createEvent(owner.token, org.id, { title: 'Open Rehearsal', tax_rate_bps: 2500 });
const fee0 = await createTicketType(owner.token, org.id, ef.id, { name: 'Fee only', price_cents: 0, fee_cents: 1 });
const nothing = await createTicketType(owner.token, org.id, ef.id, { name: 'Nothing', price_cents: 0, fee_cents: 0 });
await publish(owner.token, org.id, ef.id);
const o1 = await order(buyer, ef.id, [{ ticket_type_id: fee0.id, quantity: 1 }]);
r.check('X3 price 0 + fee 1 (+ tax 0) is pending, not free', o1.status === 201 && o1.body.order.status === 'pending' && o1.body.order.total_cents === 1 + expectedTax(0, 1, 2500), JSON.stringify(o1.body?.order && { st: o1.body.order.status, tot: o1.body.order.total_cents }));
const o2 = await order(buyer, ef.id, [{ ticket_type_id: nothing.id, quantity: 1 }]);
r.check('X3 price 0 + fee 0 is free and paid at once', o2.status === 201 && o2.body.order.status === 'paid' && o2.body.order.total_cents === 0 && o2.body.tickets.length === 1);
const freeEntry = (await readLedger(owner.token, org.id)).items.find((i) => i.order_id === o2.body?.order?.id);
r.check('X3 free order writes no ledger entry', !freeEntry);

// X4. Who sees amounts.
const other = await api('GET', `/api/orders/${first.body.order.id}`, { token: buyer2.token });
r.check('X4 another buyer cannot read an order (404)', other.status === 404, `${other.status}`);
const pubEv = await api('GET', `/api/events/${ev.id}`);
r.check('X4 public event shows tax_rate_bps and fee_cents (spec requires)', pubEv.status === 200 && pubEv.body.event.tax_rate_bps === 2000 && pubEv.body.ticket_types[0].fee_cents === 500);
r.check('X4 public event leaks no order or ledger amounts', !/(subtotal_cents|fees_cents|refunded_cents|gross_cents|amount_cents)/.test(pubEv.text));
const stLed = await api('GET', `/api/orgs/${org.id}/ledger`, { token: staff.token });
r.check('X4 staff (no team) cannot read the ledger (403)', stLed.status === 403, `${stLed.status}`);
const entryKeys = Object.keys((await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).body.items[0] ?? {});
r.check('X4 ledger entry fields', entryKeys.every((k) => ['id', 'org_id', 'order_id', 'type', 'amount_cents', 'created_at'].includes(k)), entryKeys.join(','));
const myTickets = await api('GET', '/api/me/tickets?limit=100', { token: buyer2.token });
r.check('X4 /me/tickets shows only the caller\'s tickets', myTickets.body.items.every((t) => t.holder_email === buyer2.email), `${myTickets.body.items.length}`);

// X5. Price and fee edits racing order creation.
const er = await createEvent(owner.token, org.id, { title: 'Busy Night', tax_rate_bps: 1300 });
const tr = await createTicketType(owner.token, org.id, er.id, { price_cents: 1000, fee_cents: 10, quantity: 1000 });
await publish(owner.token, org.id, er.id);
const sets = [[1000, 10], [2001, 21], [3003, 33], [4005, 45], [5007, 57]];
const tasks = [];
for (let i = 0; i < 30; i += 1) tasks.push(() => order(buyer, er.id, [{ ticket_type_id: tr.id, quantity: 1 }]));
const edits = sets.slice(1).map(([p, f]) => () => api('PATCH', `/api/orgs/${org.id}/events/${er.id}/ticket-types/${tr.id}`, { token: owner.token, body: { price_cents: p, fee_cents: f } }));
const mixed = [];
for (let i = 0; i < tasks.length; i += 1) {
  mixed.push(tasks[i]);
  if (i % 7 === 3 && edits.length) mixed.push(edits.shift());
}
const running = [];
const results = [];
let idx = 0;
const worker = async () => {
  while (idx < mixed.length) {
    const t = mixed[idx++];
    results.push(await t());
  }
};
for (let w = 0; w < 10; w += 1) running.push(worker());
await Promise.all(running);
const orders = results.filter((x) => x.body?.order);
const editResults = results.filter((x) => x.body?.ticket_type);
r.check('X5 all 30 purchases answered 201', orders.length === 30 && orders.every((x) => x.status === 201), `${orders.length} orders, statuses ${[...new Set(orders.map((x) => x.status))]}`);
r.check('X5 all 4 edits answered 200', editResults.length === 4 && editResults.every((x) => x.status === 200), `${editResults.length} edits`);
const okSet = orders.every((x) => {
  const o = x.body.order;
  return sets.some(([p, f]) => o.subtotal_cents === p && o.fees_cents === f && o.tax_cents === expectedTax(p, f, 1300) && o.total_cents === p + f + o.tax_cents);
});
r.check('X5 every order matches one price/fee set, tax exact', orders.length === 30 && okSet && results.every((x) => x.status < 500), `${orders.length} orders, statuses ${[...new Set(results.map((x) => x.status))]}`);

r.finish();
