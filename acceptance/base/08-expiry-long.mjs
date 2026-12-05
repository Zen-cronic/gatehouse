// Base spec: the edges of expires_at for pay and cancel, and promotion of released units.
// Takes about ORDER_HOLD_SECONDS to run.
import fs from 'node:fs';
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, isZ } from './lib.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = (t) => sleep(Math.max(0, t - Date.now()));
const a = await mkUser('Owner'); const org = await mkOrg(a);
const ev = await mkEvent(a, org.id);
const t1 = await mkTT(a, org.id, ev.id, { name: 'WL', quantity: 2, price_cents: 1000 });
const t2 = await mkTT(a, org.id, ev.id, { name: 'Plain', quantity: 3, price_cents: 500 });
const t3 = await mkTT(a, org.id, ev.id, { name: 'Edge', quantity: 20, price_cents: 100 });
await publish(a, org.id, ev.id);
const u1 = await mkUser('Buyer1'); const w1 = await mkUser('Wait1'); const w2 = await mkUser('Wait2'); const w3 = await mkUser('Wait3'); const e = await mkUser('Edge');
const o1 = (await mkOrder(u1, ev.id, [{ ticket_type_id: t1.id, quantity: 2 }])).json.order;
const o2 = (await mkOrder(u1, ev.id, [{ ticket_type_id: t2.id, quantity: 2 }])).json.order;
for (const w of [w1, w2, w3]) await req('POST', `/events/${ev.id}/ticket-types/${t1.id}/waitlist`, { token: w.token });
const edge = [];
for (let i = 0; i < 6; i++) { await sleep(170); const sent = Date.now(); const o = (await mkOrder(e, ev.id, [{ ticket_type_id: t3.id, quantity: 1 }])).json.order; edge.push({ o, sent }); }
console.log('setup done', new Date().toISOString(), 'o1 expires', o1.expires_at, 'edge', edge.map((x) => `${x.sent % 1000}ms->${x.o.expires_at}`).join(' '));
const myOrders = async (u) => (await req('GET', '/me/orders', { token: u.token })).json.items;
const rem = async (id) => (await req('GET', `/events/${ev.id}`)).json.ticket_types.find((t) => t.id === id).remaining;

sec('Expiry');
// 1.5s before expiry: pay succeeds
await until(Date.parse(edge[0].o.expires_at) - 1500);
const early = await pay(e, edge[0].o.id);
check('pay 1.5s before expires_at succeeds', early.status === 200, [early.status, early.text.slice(0, 120)]);
// boundary: act 40ms after displayed expires_at
const out = await Promise.all(edge.slice(1).map(async (x, i) => { await until(Date.parse(x.o.expires_at) + 40); const at = Date.now(); const r = i < 3 ? await pay(e, x.o.id) : await req('POST', `/orders/${x.o.id}/cancel`, { token: e.token }); return { action: i < 3 ? 'pay' : 'cancel', created_phase_ms: x.sent % 1000, after_expires_ms: at - Date.parse(x.o.expires_at), status: r.status, code: r.json?.error?.code }; }));
note('acting 40ms after displayed expires_at', JSON.stringify(out));
check('pay/cancel just after expires_at always 409 invalid_order_state', out.every((x) => x.status === 409 && x.code === 'invalid_order_state'), out);
await until(Date.parse(o1.expires_at) + 3000);
const exp = Date.parse(o1.expires_at);
const wl = []; for (const w of [w1, w2, w3]) { const o = await myOrders(w); const p = await req('GET', `/events/${ev.id}/ticket-types/${t1.id}/waitlist/me`, { token: w.token }); wl.push({ orders: o, pos: p.status === 200 ? p.json.position : p.status }); }
check('3s after expiry, untouched: 2 released units promoted waiters 1 and 2 (pending, 1 ticket each)', wl[0].orders.length === 1 && wl[1].orders.length === 1 && wl[0].orders[0].status === 'pending' && wl[0].orders[0].total_cents === 1000 && wl[0].orders[0].items[0].quantity === 1, wl.map((x) => [x.orders.map((o) => o.status), x.pos]));
check('promoted removed from waitlist; waiter 3 now position 1', wl[0].pos === 404 && wl[1].pos === 404 && wl[2].pos === 1 && wl[2].orders.length === 0, wl.map((x) => x.pos));
note('promoted order created_at vs expired order expires_at', `${wl[0].orders[0]?.created_at} vs ${o1.expires_at}`);
check('promoted hold = ORDER_HOLD_SECONDS from promotion', wl[0].orders[0] && Math.abs(Date.parse(wl[0].orders[0].expires_at) - Date.parse(wl[0].orders[0].created_at) - (Date.parse(o1.expires_at) - Date.parse(o1.created_at))) <= 1000, wl[0].orders[0]);
check('plain type inventory released by expiry (remaining 3), no request touching the order', (await rem(t2.id)) === 3, await rem(t2.id));
check('waitlisted type still remaining 0', (await rem(t1.id)) === 0, await rem(t1.id));
const g1 = await req('GET', `/orders/${o1.id}`, { token: u1.token });
check('expired order shows expired', g1.json.order.status === 'expired', g1.json.order.status);
expectErr('pay expired 409 invalid_order_state', await pay(u1, o1.id), 409, 'invalid_order_state');
expectErr('cancel expired 409 invalid_order_state', await req('POST', `/orders/${o2.id}/cancel`, { token: u1.token }), 409, 'invalid_order_state');
const mo = await myOrders(u1);
check('/me/orders lists them as expired', mo.length === 2 && mo.every((o) => o.status === 'expired'), mo.map((o) => o.status));
const oo = (await req('GET', `/orgs/${org.id}/orders?limit=100`, { token: a.token })).json.items;
check('org orders list shows expired', oo.filter((o) => [o1.id, o2.id].includes(o.id)).every((o) => o.status === 'expired'));
const L = (await req('GET', `/orgs/${org.id}/ledger`, { token: a.token })).json;
check('ledger only has the one early payment (100)', L.items.length === 1 && L.summary.gross_cents === 100, L.summary);
const re = await mkOrder(e, ev.id, [{ ticket_type_id: t2.id, quantity: 3 }]);
check('released inventory is purchasable again', re.status === 201, re.text.slice(0, 120));
summary();
fs.writeFileSync(new URL('./expiry-phase1.done', import.meta.url), new Date().toISOString());
// phase 2: promoted order expires -> next promoted
const p1 = wl[0].orders[0];
if (p1) {
  const pw = await pay(w2, wl[1].orders[0].id);
  check('promoted waiter 2 pays 200', pw.status === 200, pw.status);
  await until(Date.parse(p1.expires_at) + 3000);
  const w3o = await myOrders(w3);
  check('promoted order expired -> next in line (waiter 3) promoted', w3o.length === 1 && w3o[0].status === 'pending', w3o.map((o) => o.status));
  check('first promoted order now expired', (await myOrders(w1))[0]?.status === 'expired');
  expectErr('waiter 3 off the waitlist', await req('GET', `/events/${ev.id}/ticket-types/${t1.id}/waitlist/me`, { token: w3.token }), 404, 'not_found');
  summary();
}
