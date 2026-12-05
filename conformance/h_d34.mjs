import { api, reg, setup, order, pay, key, check, expect, summary, sleep } from './lib.mjs';
const W = (ev, tt) => `/api/events/${ev}/ticket-types/${tt}/waitlist`;
const poll = async (fn, ms = 4000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(200); } };
const { owner, org, event, ticketType } = await setup({ quantity: 1 });
const b = await reg(); const w = await reg(); const w2 = await reg(); const late = await reg();
const o = await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]);
expect('join while open', await api('POST', W(event.id, ticketType.id), { token: w.token }), 201);
const past = new Date(Date.now() - 60000).toISOString();
expect('close sales window (sales_end in the past)', await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticketType.id}`, { token: owner.token, body: { sales_end: past } }), 200);
expect('order with window closed -> sales_closed (before sold_out)', await order(late.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]), 409, 'sales_closed');
const jl = await api('POST', W(event.id, ticketType.id), { token: w2.token }); console.log('join with ticket-type window closed, event not started:', jl.status, jl.code ?? '', JSON.stringify(jl.body));
const pb = await pay(b.token, o.body.order.id, '4000000000000002'); expect('declined while window closed keeps pending', pb, 402, 'payment_declined');
expect('cancel releases', await api('POST', `/api/orders/${o.body.order.id}/cancel`, { token: b.token }), 200);
const wo = await poll(async () => (await api('GET', '/api/me/orders', { token: w.token })).body.items[0]);
check('D34: release after sales_end, before start, promotes the first in line', wo?.status === 'pending', JSON.stringify(wo));
if (wo) { const p = await pay(w.token, wo.id); expect('promoted order pays after sales_end', p, 200); }
const t = (await api('GET', `/api/events/${event.id}`)).body.ticket_types[0]; check('remaining 0', t.remaining === 0, String(t.remaining));
summary();
