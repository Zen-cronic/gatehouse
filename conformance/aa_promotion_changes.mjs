// Waitlist promotion, what the order fix of 16:21 changed: a promoted order's hold
// starts when it is promoted, and nobody is promoted once the event has started.
import { api, reg, mkOrg, mkEvent, mkTT, publish, setup, order, check, expect, summary, sleep } from './lib.mjs';
const poll = async (fn, ms = 5000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(200); } };
const torontoLocal = (ms) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`; };
const W = (ev, tt) => `/api/events/${ev}/ticket-types/${tt}/waitlist`;
{
  const { event, ticketType } = await setup({ quantity: 1 }); const b = await reg('Bea Buyer'); const w = await reg('Wren Waiter');
  const o = await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]); expect('join', await api('POST', W(event.id, ticketType.id), { token: w.token }), 201);
  await sleep(3000); const t0 = Date.now(); expect('cancel releases the unit', await api('POST', `/api/orders/${o.body.order.id}/cancel`, { token: b.token }), 200);
  const wo = await poll(async () => (await api('GET', '/api/me/orders', { token: w.token })).body.items[0]);
  const hold = wo ? Date.parse(wo.expires_at) - t0 : NaN; check('the promoted order holds for ORDER_HOLD_SECONDS from the promotion, not from the join (600 s, within 3 s)', wo?.status === 'pending' && hold >= 599000 && hold <= 603000, `${hold} ms`);
  check('its expires_at is later than the cancelled order\'s', wo && Date.parse(wo.expires_at) > Date.parse(o.body.order.expires_at));
}
{
  const owner = await reg('Odile Owner'); const org = await mkOrg(owner.token); const startMs = Date.now() + 7000;
  const ev = await mkEvent(owner.token, org.id, { starts_at_local: torontoLocal(startMs), ends_at_local: torontoLocal(startMs + 3600000) }); const tt = await mkTT(owner.token, org.id, ev.id, { quantity: 2 }); await publish(owner.token, org.id, ev.id);
  const b = await reg('Bea Buyer'); const w1 = await reg('Wren Waiter'); const w2 = await reg('Wes Waiter');
  const o1 = await order(b.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]); const o2 = await order(b.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  expect('two waiting before the start', await api('POST', W(ev.id, tt.id), { token: w1.token }), 201); await api('POST', W(ev.id, tt.id), { token: w2.token });
  expect('a release before the start', await api('POST', `/api/orders/${o1.body.order.id}/cancel`, { token: b.token }), 200);
  const p1 = await poll(async () => (await api('GET', '/api/me/orders', { token: w1.token })).body.items[0]); check('promotes the first in line', p1?.status === 'pending');
  await sleep(Math.max(0, Date.parse(ev.starts_at) - Date.now()) + 1200);
  expect('a release after the event has started', await api('POST', `/api/orders/${o2.body.order.id}/cancel`, { token: b.token }), 200); await sleep(2500);
  check('promotes nobody', (await api('GET', '/api/me/orders', { token: w2.token })).body.items.length === 0);
  expect('the order promoted before the start can still be cancelled', await api('POST', `/api/orders/${p1.id}/cancel`, { token: w1.token }), 200); await sleep(2000);
  check('and its unit goes to nobody either', (await api('GET', '/api/me/orders', { token: w2.token })).body.items.length === 0);
  expect('ordering stays closed', await order(w2.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]), 409, 'sales_closed');
}
summary();
