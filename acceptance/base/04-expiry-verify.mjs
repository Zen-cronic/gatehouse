// Base spec, expiry part 2: expired orders release stock and promote the waitlist.
// Reads the state that 04-expiry-setup.mjs saved.
import fs from 'node:fs';
import { req, sec, check, note, expectErr, summary, pay, mkOrder, isZ } from './lib.mjs';
const s = JSON.parse(fs.readFileSync(new URL('./expiry-state.json', import.meta.url), 'utf8'));
sec('Expiry');
console.log('now', new Date().toISOString(), 'expires_at was', s.o1.expires_at);
const g1 = await req('GET', `/orders/${s.o1.id}`, { token: s.u1.token });
const g2 = await req('GET', `/orders/${s.o2.id}`, { token: s.u1.token });
check('unpaid order past expires_at shows expired (waitlisted type)', g1.json.order.status === 'expired', g1.json.order.status);
check('unpaid order past expires_at shows expired (plain type)', g2.json.order.status === 'expired', g2.json.order.status);
const ev = await req('GET', `/events/${s.ev.id}`);
const r1 = ev.json.ticket_types.find((t) => t.id === s.t1.id).remaining; const r2 = ev.json.ticket_types.find((t) => t.id === s.t2.id).remaining;
check('plain type: inventory released (remaining back to 3)', r2 === 3, r2);
expectErr('pay expired 409 invalid_order_state', await pay(s.u1, s.o1.id), 409, 'invalid_order_state');
expectErr('cancel expired 409 invalid_order_state', await req('POST', `/orders/${s.o1.id}/cancel`, { token: s.u1.token }), 409, 'invalid_order_state');
expectErr('pay expired with bad card: 400 before 409', await pay(s.u1, s.o1.id, 'zzz'), 400, 'invalid_card');
const lists = [];
for (const w of [s.w1, s.w2, s.w3]) { const o = (await req('GET', '/me/orders', { token: w.token })).json.items; const p = await req('GET', `/events/${s.ev.id}/ticket-types/${s.t1.id}/waitlist/me`, { token: w.token }); lists.push({ orders: o.map((x) => [x.status, x.created_at, x.expires_at, x.total_cents, JSON.stringify(x.items)]), wl: p.status === 200 ? p.json.position : p.status }); }
console.log(JSON.stringify(lists, null, 1));
const promotedAt = lists[0].orders[0]?.[1];
check('expiry released 2 units: waiters 1 and 2 each got a 1-ticket order', lists[0].orders.length === 1 && lists[1].orders.length === 1 && lists[0].orders[0][3] === 1000, lists);
check('promoted waiters removed from waitlist', lists[0].wl === 404 && lists[1].wl === 404, lists.map((l) => l.wl));
note('promotion happened (created_at of promoted order) vs expires_at', `${promotedAt} vs ${s.o1.expires_at}`);
check('promotion happened within 5s of expires_at (no request needed to trigger)', promotedAt && Math.abs(Date.parse(promotedAt) - Date.parse(s.o1.expires_at)) <= 5000, promotedAt);
note('waiter 3 state / waitlisted type remaining', `${JSON.stringify(lists[2])} / remaining=${r1}`);
const mo = (await req('GET', '/me/orders', { token: s.u1.token })).json.items;
check('expired orders listed as expired in /me/orders', mo.every((o) => o.status === 'expired'), mo.map((o) => o.status));
summary();
