// Journey 9: sentences of Addendum B that join promo codes, fees and tax with
// refunds, cancellation, CSV import and public reads, found untested by the
// second-tool audit of tests/combined/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, newOrg, newEvent, order, pay, getOrder, refund, cancelEvent, mustPromo, api, evPath, promosPath, ledger, walk,
  importCsv, expectErr, expectOk, taxOf, uniq, email,
} from '../helpers/combined.mjs';

const BPS = 1300;

async function world() {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Wexford Lane Hall');
  const { event, tt: [main, side] } = await newEvent(owner.token, org.id, {
    tax_rate_bps: BPS, types: [{ name: 'Main', price_cents: 3000, fee_cents: 400, quantity: 30 }, { name: 'Side', price_cents: 1000, fee_cents: 100, quantity: 30 }],
  });
  return { owner, org, event, main, side };
}
const code = (p) => `${p}-${uniq('c').slice(-6)}`;
const totals = (o) => [o.subtotal_cents, o.discount_cents, o.fees_cents, o.tax_cents, o.total_cents];

test('J9: public reads show a non-zero fee and tax rate; an empty ticket_type_ids list discounts every type', async () => {
  const w = await world();
  // Addendum B 2, "Public ticket type responses include fee_cents, and public event responses include tax_rate_bps"
  const pub = expectOk(await api('GET', `/api/events/${w.event.id}`), 200);
  assert.equal(pub.event.tax_rate_bps, BPS);
  assert.deepEqual(pub.ticket_types.map((t) => t.fee_cents).sort((a, b) => a - b), [100, 400]);
  // Addendum B 1, "Omitted or empty means every ticket type of the event."
  const all = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: code('all'), discount_type: 'percent', discount_value: 50, ticket_type_ids: [] });
  const buyer = await person('buyer');
  const o = expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.main.id, quantity: 1 }, { ticket_type_id: w.side.id, quantity: 1 }], { promo: all.code }), 201).order;
  assert.deepEqual(totals(o), [4000, 2000, 500, taxOf(1500, 400, BPS) + taxOf(500, 100, BPS), 2500 + taxOf(1500, 400, BPS) + taxOf(500, 100, BPS)]);
});

test('J9: inactive, not yet started and ended codes are refused with the same 400 and message as an unknown one', async () => {
  const w = await world();
  const later = new Date(Date.now() + 86400000).toISOString().replace(/\.\d+Z$/, 'Z');
  const earlier = new Date(Date.now() - 86400000).toISOString().replace(/\.\d+Z$/, 'Z');
  const off = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: code('off'), discount_type: 'percent', discount_value: 10, active: false });
  const soon = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: code('soon'), discount_type: 'percent', discount_value: 10, starts_at: later });
  const ended = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: code('ended'), discount_type: 'percent', discount_value: 10, starts_at: new Date(Date.now() - 2 * 86400000).toISOString().replace(/\.\d+Z$/, 'Z'), ends_at: earlier });
  const buyer = await person('buyer');
  const line = [{ ticket_type_id: w.main.id, quantity: 1 }];
  const unknown = await order(buyer.token, w.event.id, line, { promo: 'GHOST-CODE' });
  expectErr(unknown, 400, 'invalid_promo_code');
  for (const c of [off, soon, ended]) {
    const r = await order(buyer.token, w.event.id, line, { promo: c.code });
    expectErr(r, 400, 'invalid_promo_code', c.code);
    assert.equal(r.body.error.message, unknown.body.error.message, '"All four cases use the same message."');
  }
  // Nothing was held by the refused orders.
  const pub = expectOk(await api('GET', `/api/events/${w.event.id}`), 200);
  assert.equal(pub.ticket_types.find((t) => t.id === w.main.id).remaining, 30);
});

test('J9: a code that makes the total 0 issues tickets at once, counts a redemption and writes no ledger entry; a fee keeps an order unpaid', async () => {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Wexford Lane Hall');
  const { event, tt: [nofee, fee] } = await newEvent(owner.token, org.id, {
    tax_rate_bps: BPS, types: [{ name: 'Comp Row', price_cents: 1500, quantity: 5 }, { name: 'Booking Fee Row', price_cents: 1500, fee_cents: 99, quantity: 5 }],
  });
  const full = await mustPromo(owner.token, org.id, event.id, { code: code('full'), discount_type: 'percent', discount_value: 100 });
  const buyer = await person('buyer');
  // Addendum B 2, "An order is free only when its total_cents is 0"; B5 the redemption counts.
  const free = expectOk(await order(buyer.token, event.id, [{ ticket_type_id: nofee.id, quantity: 2 }], { promo: full.code }), 201, 'free by code');
  assert.deepEqual([free.order.status, free.order.total_cents, free.tickets.length], ['paid', 0, 2]);
  const other = await person('buyer');
  const feeOnly = expectOk(await order(other.token, event.id, [{ ticket_type_id: fee.id, quantity: 1 }], { promo: full.code }), 201, 'fee remains');
  assert.deepEqual([feeOnly.order.status, feeOnly.order.total_cents], ['pending', 99 + taxOf(0, 99, BPS)]);
  const list = expectOk(await api('GET', promosPath(org.id, event.id), { token: owner.token }), 200);
  assert.equal(list.items[0].redemptions, 2);
  assert.equal((await ledger(owner.token, org.id)).items.length, 0, 'no payment entry for a free order');
});

test('J9: fee and tax changed between order and payment leave the order\'s amounts; a multi-ticket refund is the sum; a refund never frees the code', async () => {
  const w = await world();
  const promo = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: code('keep'), discount_type: 'amount', discount_value: 500 });
  const buyer = await person('buyer');
  const made = expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.main.id, quantity: 3 }], { promo: promo.code }), 201).order;
  // Addendum B 2, fee_cents and tax_rate_bps are "Settable on create and PATCH"; "never changes orders that already exist."
  assert.equal(expectOk(await api('PATCH', `${evPath(w.org.id, w.event.id)}/ticket-types/${w.main.id}`, { token: w.owner.token, body: { fee_cents: 900 } }), 200).ticket_type.fee_cents, 900);
  assert.equal(expectOk(await api('PATCH', evPath(w.org.id, w.event.id), { token: w.owner.token, body: { tax_rate_bps: 2500 } }), 200).event.tax_rate_bps, 2500);
  const tax = taxOf(2500, 400, BPS);
  const paid = expectOk(await pay(buyer.token, made.id), 200);
  assert.deepEqual(totals(paid.order), totals(made));
  for (const t of paid.tickets) assert.deepEqual([t.price_paid_cents, t.fee_cents, t.tax_cents], [2500, 400, tax]);
  // Addendum B 2, "A refund's amount_cents is the sum of its tickets' refunded_cents."
  const r = expectOk(await refund(w.owner.token, w.org.id, made.id, paid.tickets.map((t) => t.id)), 201);
  assert.equal(r.refund.amount_cents, 3 * (2500 + tax));
  assert.equal(r.order.status, 'refunded');
  const read = expectOk(await getOrder(buyer.token, made.id), 200);
  assert.equal(read.tickets.reduce((s, t) => s + t.refunded_cents, 0), r.refund.amount_cents);
  // Addendum B 1, "Refunds never release a redemption" and the user's order "was paid".
  expectErr(await order(buyer.token, w.event.id, [{ ticket_type_id: w.main.id, quantity: 1 }], { promo: promo.code }), 409, 'promo_code_already_used', 'after a full refund');
  // A new order uses the new fee and rate.
  const fresh = expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.main.id, quantity: 1 }]), 201).order;
  assert.deepEqual(totals(fresh), [3000, 0, 900, taxOf(3000, 900, 2500), 3900 + taxOf(3000, 900, 2500)]);
});

test('J9: cancelling an event refunds the discounted price paid plus fee and tax; CSV-imported tickets cost nothing despite a fee', async () => {
  const w = await world();
  // Addendum B 2, "Tickets issued by CSV import cost nothing: price, fee and tax are all 0."
  const perpetua = email('perpetua');
  const imp = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, `email,name,ticket_type\n${perpetua},Perpetua Vance,Main\n`), 200, 'import');
  assert.equal(imp.imported, 1);
  const guest = (await walk(w.owner.token, `${evPath(w.org.id, w.event.id)}/attendees?q=${encodeURIComponent(perpetua)}`)).items[0];
  assert.deepEqual([guest.price_paid_cents, guest.fee_cents, guest.tax_cents], [0, 0, 0]);
  const promo = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: code('gone'), discount_type: 'percent', discount_value: 20 });
  const buyer = await person('buyer');
  const paid = expectOk(await pay(buyer.token, expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.main.id, quantity: 2 }], { promo: promo.code }), 201).order.id), 200);
  expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id), 200, 'cancel');
  // Addendum B 2, "Cancelling an event refunds everything paid, fees included: price_paid_cents + fee_cents + tax_cents for each ticket."
  const each = 2400 + 400 + taxOf(2400, 400, BPS);
  const read = expectOk(await getOrder(buyer.token, paid.order.id), 200);
  for (const t of read.tickets) assert.deepEqual([t.status, t.refunded_cents], ['void', each]);
  const l = await ledger(w.owner.token, w.org.id);
  assert.deepEqual([l.summary.gross_cents, l.summary.refunded_cents, l.summary.net_cents, l.summary.fees_cents, l.summary.tax_cents], [2 * each, 2 * each, 0, 0, 0]);
  const g = (await walk(w.owner.token, `${evPath(w.org.id, w.event.id)}/attendees?q=${encodeURIComponent(perpetua)}`)).items[0];
  assert.deepEqual([g.status, g.refunded_cents ?? 0], ['void', 0], 'an imported ticket is voided and paid back nothing');
});
