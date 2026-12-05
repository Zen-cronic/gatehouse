// FT-S5: refunds never pay back more than was paid, never twice, never the
// fee; a cancellation pays back price + fee + tax once; the ledger adds up.
//
//   BASE_URL=http://localhost:8189 node security/ft-s5-refunds.mjs
//
// Concurrency: at most 20 requests in flight.

import {
  api, buyAndPay, createEvent, createOrg, createTicketType, expectedTax, publish, readLedger, refund, registerUser,
  reporter, uniq, BASE_URL,
} from './ft-lib.mjs';

const r = reporter('FT-S5 refunds');

const owner = await registerUser('Odette Laurent');
const buyer = await registerUser('Samir Qureshi');
const org = await createOrg(owner, 'Cedar Point Music');

const TAX = 1300;
const ev = await createEvent(owner.token, org.id, { tax_rate_bps: TAX });
const tt = await createTicketType(owner.token, org.id, ev.id, { price_cents: 2000, fee_cents: 250, quantity: 500, max_per_order: 20 });
const tt0 = await createTicketType(owner.token, org.id, ev.id, { name: 'Free entry, fee only', price_cents: 0, fee_cents: 300, quantity: 50 });
await publish(owner.token, org.id, ev.id);
const tax1 = expectedTax(2000, 250, TAX); // 293
const tax0 = expectedTax(0, 300, TAX); // 39

const ticketsOf = async (orderId) => (await api('GET', `/api/orders/${orderId}`, { token: owner.token })).body;

// a) A refund returns price paid + tax, never the fee.
const a = await buyAndPay(buyer, ev.id, [{ ticket_type_id: tt.id, quantity: 3 }]);
const ra = await refund(owner, org.id, a.order.id, [a.tickets[0].id]);
r.check('refund amount = price paid + tax', ra.status === 201 && ra.body.refund.amount_cents === 2000 + tax1, `status ${ra.status} amount ${ra.body?.refund?.amount_cents}`);
let da = await ticketsOf(a.order.id);
const va = da.tickets.find((t) => t.id === a.tickets[0].id);
r.check('void ticket refunded_cents = price paid + tax', va.status === 'void' && va.refunded_cents === 2000 + tax1, `${va.status} ${va.refunded_cents}`);
r.check('live tickets refunded_cents null', da.tickets.filter((t) => t.status !== 'void').every((t) => t.refunded_cents === null));
r.check('order partially_refunded, totals unchanged', da.order.status === 'partially_refunded' && da.order.total_cents === 3 * (2250 + tax1), `${da.order.status} ${da.order.total_cents}`);

// b) The same ticket again, new key: 409 already_refunded.
const rb = await refund(owner, org.id, a.order.id, [a.tickets[0].id]);
r.check('second refund of a ticket: 409 already_refunded', rb.status === 409 && rb.body?.error?.code === 'already_refunded', `status ${rb.status}`);
// Mixed list with one void ticket: nothing refunded.
const rbm = await refund(owner, org.id, a.order.id, [a.tickets[1].id, a.tickets[0].id]);
da = await ticketsOf(a.order.id);
r.check('mixed list with a void ticket: 409 and nothing refunded', rbm.status === 409 && da.tickets.find((t) => t.id === a.tickets[1].id).status === 'valid', `status ${rbm.status}`);

// c) Same key replayed: one refund.
const keyC = uniq('rc');
const rc1 = await refund(owner, org.id, a.order.id, [a.tickets[1].id], keyC);
const rc2 = await refund(owner, org.id, a.order.id, [a.tickets[1].id], keyC);
r.check('same key replay returns same refund', rc1.status === 201 && rc2.status === 201 && rc1.body.refund.id === rc2.body.refund.id, `status ${rc1.status}/${rc2.status}`);
// Same key, different ticket: 409 idempotency_conflict.
const rc3 = await refund(owner, org.id, a.order.id, [a.tickets[2].id], keyC);
r.check('same key, different body: 409 idempotency_conflict', rc3.status === 409 && rc3.body?.error?.code === 'idempotency_conflict', `status ${rc3.status}`);

// d) 15 concurrent refunds of the same ticket with different keys.
const d = await buyAndPay(buyer, ev.id, [{ ticket_type_id: tt.id, quantity: 2 }]);
const dres = await Promise.all(Array.from({ length: 15 }, () => refund(owner, org.id, d.order.id, [d.tickets[0].id])));
const d201 = dres.filter((x) => x.status === 201).length;
r.check('15 concurrent refunds of one ticket: exactly one 201, rest 409, no 5xx', d201 === 1 && dres.every((x) => x.status === 201 || x.status === 409), `statuses ${JSON.stringify(dres.map((x) => x.status))}`);
// e) 15 concurrent with the same key on another ticket.
const keyE = uniq('re');
const eres = await Promise.all(Array.from({ length: 15 }, () => refund(owner, org.id, d.order.id, [d.tickets[1].id], keyE)));
const eBodies = new Set(eres.map((x) => x.text));
r.check('15 concurrent same-key refunds: all 201 with the same body (one refund, replays)', eres.every((x) => x.status === 201) && eBodies.size === 1, `statuses ${JSON.stringify([...new Set(eres.map((x) => x.status))])}, distinct bodies ${eBodies.size}`);
const ledgerD = (await readLedger(owner.token, org.id)).items.filter((i) => i.order_id === d.order.id && i.type === 'refund');
r.check('order d has exactly two refund entries', ledgerD.length === 2 && ledgerD.every((i) => i.amount_cents === 2000 + tax1), JSON.stringify(ledgerD.map((i) => i.amount_cents)));

// f) A ticket with price 0 and a fee: refund returns only the tax.
const f = await buyAndPay(buyer, ev.id, [{ ticket_type_id: tt0.id, quantity: 2 }]);
r.check('price 0 + fee order is not free: paid via card, total = fee + tax', f.order.total_cents === 2 * (300 + tax0), `total ${f.order.total_cents}`);
const rf = await refund(owner, org.id, f.order.id, [f.tickets[0].id]);
r.check('price 0 + fee ticket refund = tax only', rf.status === 201 && rf.body.refund.amount_cents === tax0, `amount ${rf.body?.refund?.amount_cents}`);

// g) Refunds racing an event cancellation.
const evg = await createEvent(owner.token, org.id, { title: 'Race Night', tax_rate_bps: 2500 });
const ttg = await createTicketType(owner.token, org.id, evg.id, { price_cents: 1001, fee_cents: 333, quantity: 200 });
await publish(owner.token, org.id, evg.id);
const gOrders = [];
for (let i = 0; i < 8; i += 1) gOrders.push(await buyAndPay(buyer, evg.id, [{ ticket_type_id: ttg.id, quantity: 3 }]));
const taxg = expectedTax(1001, 333, 2500); // 333.5 -> 334
const raceTasks = gOrders.map((o) => refund(owner, org.id, o.order.id, [o.tickets[0].id, o.tickets[1].id]));
raceTasks.splice(4, 0, api('POST', `/api/orgs/${org.id}/events/${evg.id}/cancel`, { token: owner.token }));
const raced = await Promise.all(raceTasks);
r.check('race: no 5xx', raced.every((x) => x.status < 500), JSON.stringify(raced.map((x) => x.status)));
let raceOk = true;
let sumTickets = 0;
const gIds = new Set(gOrders.map((o) => o.order.id));
for (const o of gOrders) {
  const dg = await ticketsOf(o.order.id);
  if (dg.order.status !== 'refunded') raceOk = false;
  for (const t of dg.tickets) {
    if (t.status !== 'void') raceOk = false;
    if (t.refunded_cents !== 1001 + taxg && t.refunded_cents !== 1001 + 333 + taxg) raceOk = false;
    sumTickets += t.refunded_cents ?? 0;
  }
}
r.check('race: every ticket void once, refunded_cents is refund or cancel amount', raceOk);
const ledG = (await readLedger(owner.token, org.id)).items.filter((i) => gIds.has(i.order_id));
const refG = ledG.filter((i) => i.type === 'refund').reduce((s, i) => s + i.amount_cents, 0);
const payG = ledG.filter((i) => i.type === 'payment').reduce((s, i) => s + i.amount_cents, 0);
r.check('race: refund entries = sum of refunded_cents', refG === sumTickets, `entries ${refG} tickets ${sumTickets}`);
r.check('race: never more refunded than paid', refG <= payG, `refunded ${refG} paid ${payG}`);

// h) Partial refund, then cancellation: kept fee stays kept, the rest pays back everything.
const evh = await createEvent(owner.token, org.id, { title: 'Late Show', tax_rate_bps: TAX });
const tth = await createTicketType(owner.token, org.id, evh.id, { price_cents: 2000, fee_cents: 250, quantity: 50 });
await publish(owner.token, org.id, evh.id);
const h = await buyAndPay(buyer, evh.id, [{ ticket_type_id: tth.id, quantity: 3 }]);
await refund(owner, org.id, h.order.id, [h.tickets[0].id]);
// Imported (complimentary) ticket on the same event.
const fd = new FormData();
fd.append('file', new Blob(['email,name,ticket_type\nguest.one@example.org,Guest One,General\n'], { type: 'text/csv' }), 'guests.csv');
const imp = await fetch(`${BASE_URL}/api/orgs/${org.id}/events/${evh.id}/attendees/import`, { method: 'POST', headers: { authorization: `Bearer ${owner.token}` }, body: fd });
const impBody = await imp.json().catch(() => null);
r.check('import of one complimentary ticket', imp.status === 200 && impBody?.imported === 1, `status ${imp.status} ${JSON.stringify(impBody)}`);
const ch = await api('POST', `/api/orgs/${org.id}/events/${evh.id}/cancel`, { token: owner.token });
r.check('cancel after partial refund: 200', ch.status === 200, `status ${ch.status}`);
const dh = await ticketsOf(h.order.id);
const byId = new Map(dh.tickets.map((t) => [t.id, t]));
r.check('earlier refunded ticket keeps price + tax (fee kept)', byId.get(h.tickets[0].id).refunded_cents === 2000 + tax1);
r.check('cancelled tickets get price + fee + tax', [1, 2].every((i) => byId.get(h.tickets[i].id).refunded_cents === 2000 + 250 + tax1), JSON.stringify(dh.tickets.map((t) => t.refunded_cents)));
const att = await api('GET', `/api/orgs/${org.id}/events/${evh.id}/attendees?limit=100`, { token: owner.token });
const comp = att.body?.items?.find((t) => t.order_id === null);
r.check('imported ticket: price, fee, tax 0 and refunded_cents 0 after cancel', comp && comp.price_cents === 0 && comp.fee_cents === 0 && comp.tax_cents === 0 && comp.status === 'void' && comp.refunded_cents === 0, JSON.stringify(comp && { p: comp.price_cents, f: comp.fee_cents, t: comp.tax_cents, s: comp.status, r: comp.refunded_cents }));
const rh = await refund(owner, org.id, h.order.id, [h.tickets[1].id]);
r.check('refund after cancellation: 409, no second payback', rh.status === 409, `status ${rh.status} ${rh.body?.error?.code}`);

// i) Whole-org invariants.
const led = await readLedger(owner.token, org.id);
const s = led.summary;
const allOrders = [];
for (let cursor = null; ;) {
  const q = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : '?limit=100';
  const page = await api('GET', `/api/orgs/${org.id}/orders${q}`, { token: owner.token });
  allOrders.push(...page.body.items);
  if (page.body.next_cursor && page.body.next_cursor === cursor) throw new Error('order list repeated a cursor');
  cursor = page.body.next_cursor;
  if (!cursor) break;
}
const everPaid = allOrders.filter((o) => ['paid', 'partially_refunded', 'refunded'].includes(o.status));
const grossExp = everPaid.reduce((acc, o) => acc + o.total_cents, 0);
let refundedExp = 0;
let feesExp = everPaid.reduce((acc, o) => acc + o.fees_cents, 0);
let taxExp = everPaid.reduce((acc, o) => acc + o.tax_cents, 0);
let overpaid = 0;
for (const e of [ev, evg, evh]) {
  for (let cursor = null; ;) {
    const q = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : '?limit=100';
    const page = await api('GET', `/api/orgs/${org.id}/events/${e.id}/attendees${q}`, { token: owner.token });
    for (const t of page.body.items) {
      if (t.status !== 'void') continue;
      refundedExp += t.refunded_cents;
      feesExp -= t.refunded_cents - t.price_paid_cents - t.tax_cents > 0 ? t.refunded_cents - t.price_paid_cents - t.tax_cents : 0;
      if (t.refunded_cents > 0) taxExp -= t.tax_cents;
      if (t.refunded_cents > t.price_paid_cents + t.fee_cents + t.tax_cents) overpaid += 1;
    }
    if (page.body.next_cursor && page.body.next_cursor === cursor) throw new Error('attendee list repeated a cursor');
    cursor = page.body.next_cursor;
    if (!cursor) break;
  }
}
r.check('gross_cents = total of every order ever paid', s.gross_cents === grossExp, `got ${s.gross_cents} expected ${grossExp}`);
r.check('refunded_cents = sum of refunded_cents over void tickets', s.refunded_cents === refundedExp, `got ${s.refunded_cents} expected ${refundedExp}`);
r.check('net_cents = gross - refunded', s.net_cents === s.gross_cents - s.refunded_cents);
r.check('fees_cents = fees charged - fees paid back', s.fees_cents === feesExp, `got ${s.fees_cents} expected ${feesExp}`);
r.check('tax_cents = tax charged - tax paid back', s.tax_cents === taxExp, `got ${s.tax_cents} expected ${taxExp}`);
r.check('no summary value negative', Object.values(s).every((v) => v >= 0), JSON.stringify(s));
r.check('no ticket refunded more than it cost', overpaid === 0, `${overpaid} overpaid`);
const refundEntries = led.items.filter((i) => i.type === 'refund').reduce((acc, i) => acc + i.amount_cents, 0);
r.check('listed refund entries add to summary.refunded_cents', refundEntries === s.refunded_cents);

r.finish();
