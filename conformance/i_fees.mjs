import { api, reg, mkOrg, mkEvent, mkTT, publish, order, pay, addMember, key, check, expect, summary, sleep } from './lib.mjs';
const poll = async (fn, ms = 4000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(200); } };
const owner = await reg('Owner Fees'); const org = await mkOrg(owner.token); const E = `/api/orgs/${org.id}/events`;
// fields, defaults, ranges
const e0 = await mkEvent(owner.token, org.id); check('tax_rate_bps defaults 0', e0.tax_rate_bps === 0, JSON.stringify(e0.tax_rate_bps));
const t0 = await mkTT(owner.token, org.id, e0.id); check('fee_cents defaults 0', t0.fee_cents === 0, JSON.stringify(t0.fee_cents));
for (const [n, v, st] of [['2500 ok', 2500, 200], ['2501', 2501, 400], ['-1', -1, 400], ['1.5', 1.5, 400], ['"13"', '13', 400], ['null', null, 400]]) expect(`PATCH tax_rate_bps ${n}`, await api('PATCH', `${E}/${e0.id}`, { token: owner.token, body: { tax_rate_bps: v } }), st, st === 400 ? 'validation_error' : undefined);
for (const [n, v, st] of [['100000000 ok', 100000000, 200], ['100000001', 100000001, 400], ['-1', -1, 400], ['1.5', 1.5, 400], ['null', null, 400]]) expect(`PATCH fee_cents ${n}`, await api('PATCH', `${E}/${e0.id}/ticket-types/${t0.id}`, { token: owner.token, body: { fee_cents: v } }), st, st === 400 ? 'validation_error' : undefined);
expect('create event tax 2501 -> 400', await api('POST', E, { token: owner.token, body: { title: 't', timezone: 'America/Toronto', starts_at_local: '2027-06-11T19:00', ends_at_local: '2027-06-11T22:00', tax_rate_bps: 2501 } }), 400, 'validation_error');
// event with 13% tax; tt price 999 fee 150 -> tax = round((999+150)*0.13 = 149.37) = 149 ; tt2 price 0 fee 250 -> tax 32.5 -> 33 (half up)
const ev = await mkEvent(owner.token, org.id, { tax_rate_bps: 1300 }); check('create with tax_rate_bps', ev.tax_rate_bps === 1300);
const a = await mkTT(owner.token, org.id, ev.id, { name: 'Floor', price_cents: 999, fee_cents: 150, quantity: 5 });
const z = await mkTT(owner.token, org.id, ev.id, { name: 'Zero', price_cents: 0, fee_cents: 250, quantity: 5 });
const f = await mkTT(owner.token, org.id, ev.id, { name: 'Free', price_cents: 0, quantity: 5 });
await publish(owner.token, org.id, ev.id);
const pub = await api('GET', `/api/events/${ev.id}`); check('public event has tax_rate_bps, tts have fee_cents', pub.body.event.tax_rate_bps === 1300 && pub.body.ticket_types.find((x) => x.id === a.id).fee_cents === 150);
const pl = await api('GET', `/api/events?org=${org.slug}`); check('public list items have tax_rate_bps', pl.body.items.every((x) => typeof x.tax_rate_bps === 'number'));
const b = await reg('Buyer Fees');
const o = await order(b.token, ev.id, [{ ticket_type_id: a.id, quantity: 2 }, { ticket_type_id: z.id, quantity: 1 }, { ticket_type_id: f.id, quantity: 1 }]);
expect('order', o, 201); const oo = o.body.order;
check('order totals: subtotal 1998, discount 0, fees 550, tax 149*2+33=331, total 2879', oo.subtotal_cents === 1998 && oo.discount_cents === 0 && oo.fees_cents === 550 && oo.tax_cents === 331 && oo.total_cents === 2879 && oo.status === 'pending', JSON.stringify({ s: oo.subtotal_cents, d: oo.discount_cents, f: oo.fees_cents, t: oo.tax_cents, tot: oo.total_cents, st: oo.status }));
const zo = await order(b.token, ev.id, [{ ticket_type_id: z.id, quantity: 1 }]); check('price 0 with a fee is not free: pending, total 283', zo.body?.order?.status === 'pending' && zo.body.order.total_cents === 283, JSON.stringify(zo.body?.order));
const fo = await order(b.token, ev.id, [{ ticket_type_id: f.id, quantity: 1 }]); check('free order (total 0) paid at once, all five totals 0', fo.body?.order?.status === 'paid' && fo.body.order.total_cents === 0 && fo.body.order.fees_cents === 0 && fo.body.order.tax_cents === 0 && fo.body.order.subtotal_cents === 0, JSON.stringify(fo.body?.order));
// change price, fee, tax after ordering: existing order unchanged
await api('PATCH', `${E}/${ev.id}/ticket-types/${a.id}`, { token: owner.token, body: { price_cents: 5000, fee_cents: 1 } }); await api('PATCH', `${E}/${ev.id}`, { token: owner.token, body: { tax_rate_bps: 500 } });
const p = await pay(b.token, oo.id); expect('pay', p, 200);
check('paid order keeps its totals after price/fee/tax edits', p.body.order.total_cents === 2879 && p.body.order.tax_cents === 331);
const tk = p.body.tickets; const ta = tk.filter((t) => t.ticket_type_id === a.id); const tz = tk.find((t) => t.ticket_type_id === z.id); const tf = tk.find((t) => t.ticket_type_id === f.id);
check('ticket A: price_paid 999 fee 150 tax 149', ta.length === 2 && ta.every((t) => t.price_paid_cents === 999 && t.fee_cents === 150 && t.tax_cents === 149), JSON.stringify(ta[0]).replace(/"code":"[^"]*"/, ''));
check('ticket Z: price_paid 0 fee 250 tax 33 (half rounds up)', tz.price_paid_cents === 0 && tz.fee_cents === 250 && tz.tax_cents === 33, `${tz.price_paid_cents} ${tz.fee_cents} ${tz.tax_cents}`);
check('ticket F: 0/0/0', tf.price_paid_cents === 0 && tf.fee_cents === 0 && tf.tax_cents === 0);
check('order totals are sums over tickets', tk.reduce((s, t) => s + t.price_paid_cents + t.fee_cents + t.tax_cents, 0) === p.body.order.total_cents);
const L = async () => (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).body;
let l = await L(); check('payment entry = total_cents; summary fees 550 tax 331', l.items.length === 1 && l.items[0].amount_cents === 2879 && l.summary.gross_cents === 2879 && l.summary.fees_cents === 550 && l.summary.tax_cents === 331, JSON.stringify(l.summary));
// new order after edits uses new values: price 5000 fee 1 tax 5% -> tax round(5001*0.05=250.05)=250
const o2 = await order(b.token, ev.id, [{ ticket_type_id: a.id, quantity: 1 }]); check('new order uses new price/fee/rate', o2.body?.order?.total_cents === 5251 && o2.body.order.tax_cents === 250, JSON.stringify(o2.body?.order));
// refund: price_paid + tax, fees kept
const R = (oid, ids) => api('POST', `/api/orgs/${org.id}/orders/${oid}/refunds`, { token: owner.token, body: { ticket_ids: ids }, headers: { 'idempotency-key': key() } });
const r = await R(oo.id, [ta[0].id, tz.id]); expect('refund A + Z', r, 201);
check('refund amount = (999+149) + (0+33) = 1181', r.body?.refund?.amount_cents === 1181, JSON.stringify(r.body?.refund));
const after = (await api('GET', `/api/orders/${oo.id}`, { token: b.token })).body; const va = after.tickets.find((t) => t.id === ta[0].id); const vz = after.tickets.find((t) => t.id === tz.id); const live = after.tickets.find((t) => t.id === ta[1].id);
check('void tickets record refunded_cents 1148 and 33; costs unchanged', va.status === 'void' && va.refunded_cents === 1148 && vz.refunded_cents === 33 && va.fee_cents === 150 && va.price_paid_cents === 999 && va.tax_cents === 149, `${va.refunded_cents} ${vz.refunded_cents}`);
console.log('refunded_cents on a live ticket:', JSON.stringify(live.refunded_cents), '| order totals after refund:', after.order.total_cents, after.order.status);
l = await L(); check('summary after refund: gross 2879 refunded 1181 net 1698 fees 550 (kept) tax 331-182=149', l.summary.gross_cents === 2879 && l.summary.refunded_cents === 1181 && l.summary.net_cents === 1698 && l.summary.fees_cents === 550 && l.summary.tax_cents === 149, JSON.stringify(l.summary));
// CSV import costs nothing
const fd = new FormData(); fd.append('file', new Blob(['email,name,ticket_type\nima@example.com,Imogen Hart,Floor\n'], { type: 'text/csv' }), 'a.csv');
const im = await api('POST', `${E}/${ev.id}/attendees/import`, { token: owner.token, form: fd }); check('import 1', im.body?.imported === 1, im.text);
const att = (await api('GET', `${E}/${ev.id}/attendees?q=ima@`, { token: owner.token })).body.items[0]; check('imported ticket: price, fee, tax all 0', att && att.price_paid_cents === 0 && att.fee_cents === 0 && att.tax_cents === 0 && att.price_cents === 0, JSON.stringify(att && { p: att.price_paid_cents, f: att.fee_cents, t: att.tax_cents }));
// waitlist promotion uses current price, fee, rate
const s = await mkTT(owner.token, org.id, ev.id, { name: 'Solo', price_cents: 1000, fee_cents: 100, quantity: 1 });
const h = await order(b.token, ev.id, [{ ticket_type_id: s.id, quantity: 1 }]); const w = await reg('Waiter Fees');
await api('POST', `/api/events/${ev.id}/ticket-types/${s.id}/waitlist`, { token: w.token });
await api('PATCH', `${E}/${ev.id}/ticket-types/${s.id}`, { token: owner.token, body: { fee_cents: 300 } });
await api('POST', `/api/orders/${h.body.order.id}/cancel`, { token: b.token });
const wo = await poll(async () => (await api('GET', '/api/me/orders', { token: w.token })).body.items[0]);
check('promoted order: subtotal 1000 fees 300 tax 65 total 1365 (5%)', wo && wo.subtotal_cents === 1000 && wo.fees_cents === 300 && wo.tax_cents === 65 && wo.total_cents === 1365 && wo.discount_cents === 0, JSON.stringify(wo));
// event cancel refunds everything paid incl. fees for live tickets (P10: earlier refund's fee stays kept)
expect('pay o2', await pay(b.token, o2.body.order.id), 200);
expect('cancel event', await api('POST', `${E}/${ev.id}/cancel`, { token: owner.token }), 200);
const fin = (await api('GET', `/api/orders/${oo.id}`, { token: b.token })).body; const liveNow = fin.tickets.find((t) => t.id === ta[1].id);
check('cancel: live ticket refunded price+fee+tax = 1298; earlier void unchanged 1148', liveNow.status === 'void' && liveNow.refunded_cents === 1298 && fin.tickets.find((t) => t.id === ta[0].id).refunded_cents === 1148, `${liveNow.refunded_cents}`);
l = await L(); const sumVoid = 1148 + 33 + 1298 + 5251; console.log('ledger after cancel:', JSON.stringify(l.items.map((i) => [i.type, i.amount_cents])), JSON.stringify(l.summary));
check('ledger: gross = every paid order (2879+5251), refunded = sum of refunded_cents over void tickets', l.summary.gross_cents === 8130 && l.summary.refunded_cents === sumVoid && l.summary.net_cents === 8130 - sumVoid, JSON.stringify(l.summary));
check('summary fees = fees charged and not refunded (150+250 kept by the refund = 400), tax 0', l.summary.fees_cents === 400 && l.summary.tax_cents === 0, JSON.stringify(l.summary));
const cs = await api('GET', `${E}/${ev.id}/attendees.csv`, { token: owner.token }); console.log('export header:', cs.text.split('\r\n')[0]);
summary();
