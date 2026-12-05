import { api, reg, mkOrg, mkEvent, mkTT, publish, setup, order, pay, buy, addMember, key, uniq, check, expect, summary, local, sleep } from './lib.mjs';
const pubTT = async (ev, tt) => (await api('GET', `/api/events/${ev}`)).body.ticket_types.find((x) => x.id === tt);
const W = (ev, tt) => `/api/events/${ev}/ticket-types/${tt}/waitlist`;
const torontoLocal = (ms) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`; };
const poll = async (fn, ms = 4000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(200); } };
{
  const { owner, org, event, ticketType } = await setup({ quantity: 3, max_per_order: 3 });
  const b = await reg('Buyer One'); const w1 = await reg('Waiter One'); const w2 = await reg('Waiter Two'); const w3 = await reg('Waiter Three');
  expect('join not sold out -> 409', await api('POST', W(event.id, ticketType.id), { token: w1.token }), 409, 'not_sold_out');
  const o = await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 3 }]);
  const j1 = await api('POST', W(event.id, ticketType.id), { token: w1.token }); expect('join 1', j1, 201); check('position 1', j1.body?.position === 1);
  const j2 = await api('POST', W(event.id, ticketType.id), { token: w2.token }); check('position 2', j2.body?.position === 2);
  const jb = await api('POST', W(event.id, ticketType.id), { token: b.token }); check('holder of the pending order may join: position 3', jb.status === 201 && jb.body?.position === 3, `${jb.status} ${jb.code}`);
  expect('leave (buyer)', await api('DELETE', W(event.id, ticketType.id), { token: b.token }), 204);
  expect('tt of another event -> 404', await api('POST', W(event.id, crypto.randomUUID()), { token: w3.token }), 404, 'not_found');
  expect('join no token -> 401', await api('POST', W(event.id, ticketType.id)), 401, 'unauthenticated');
  // cancel 3 units with 2 waiting: 2 promoted, 1 back on sale
  expect('cancel order', await api('POST', `/api/orders/${o.body.order.id}/cancel`, { token: b.token }), 200);
  const w1o = await poll(async () => (await api('GET', '/api/me/orders', { token: w1.token })).body.items[0]);
  const w2o = await poll(async () => (await api('GET', '/api/me/orders', { token: w2.token })).body.items[0]);
  check('w1 promoted: pending order, qty 1, expires_at', w1o?.status === 'pending' && w1o.items.length === 1 && w1o.items[0].quantity === 1 && w1o.total_cents === 2500 && !!w1o.expires_at, JSON.stringify(w1o));
  check('w2 promoted too (each released unit promotes one)', w2o?.status === 'pending', JSON.stringify(w2o));
  check('remaining 1: third unit back on sale (waitlist empty)', (await pubTT(event.id, ticketType.id)).remaining === 1, String((await pubTT(event.id, ticketType.id)).remaining));
  expect('promoted w1 not on list: me 404', await api('GET', W(event.id, ticketType.id) + '/me', { token: w1.token }), 404, 'not_found');
  expect('promoted w1 leave -> 404', await api('DELETE', W(event.id, ticketType.id), { token: w1.token }), 404, 'not_found');
  const d1 = await api('GET', `/api/orders/${w1o.id}`, { token: w1.token }); check('promoted order detail: tickets []', d1.status === 200 && d1.body.tickets.length === 0);
  const pw = await pay(w1.token, w1o.id); expect('promoted order can be paid', pw, 200); check('promoted paid: 1 ticket for w1', pw.body?.tickets?.length === 1 && pw.body.tickets[0].holder_email === w1.email);
  // take last unit; w3 joins; w2 cancels promoted order -> w3 promoted
  const o3 = await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]); expect('buy last unit', o3, 201);
  expect('w3 joins', await api('POST', W(event.id, ticketType.id), { token: w3.token }), 201);
  expect('public order while sold out', await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]), 409, 'sold_out');
  expect('w2 cancels promoted order', await api('POST', `/api/orders/${w2o.id}/cancel`, { token: w2.token }), 200);
  const w3o = await poll(async () => (await api('GET', '/api/me/orders', { token: w3.token })).body.items[0]); check('w3 promoted after promoted order cancelled', w3o?.status === 'pending');
  check('remaining still 0', (await pubTT(event.id, ticketType.id)).remaining === 0);
  // refund releases to waitlist: w2 rejoins, owner refunds w1 ticket
  const jj = await api('POST', W(event.id, ticketType.id), { token: w2.token }); check('w2 rejoins at 1', jj.status === 201 && jj.body.position === 1, `${jj.status} ${jj.code}`);
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${w1o.id}/refunds`, { token: owner.token, body: { ticket_ids: [pw.body.tickets[0].id] }, headers: { 'idempotency-key': key() } }); expect('refund', rf, 201);
  const w2n = await poll(async () => (await api('GET', '/api/me/orders', { token: w2.token })).body.items.find((x) => x.status === 'pending')); check('refund promotes w2', !!w2n, 'no pending order');
  // quantity raise promotes (D34) / lowering below sold+held
  expect('quantity below sold+held -> 409', await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticketType.id}`, { token: owner.token, body: { quantity: 2 } }), 409, 'quantity_below_sold');
}
{
  // sold out through CSV import; started event
  const { owner, org, event, ticketType } = await setup({ quantity: 2 });
  const fd = new FormData(); fd.append('file', new Blob(['email,name,ticket_type\nima@example.com,Imogen Hart,General\nivo@example.com,Ivo Renner,General\n'], { type: 'text/csv' }), 'a.csv');
  const im = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, { token: owner.token, form: fd }); check('import 2', im.status === 200 && im.body.imported === 2, im.text);
  check('remaining 0 after import', (await pubTT(event.id, ticketType.id)).remaining === 0);
  const w = await reg('Waiter Four'); expect('join after import sold-out', await api('POST', W(event.id, ticketType.id), { token: w.token }), 201);
  const l = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token }); check('import writes no ledger entry', l.body.items.length === 0);
  const fd2 = new FormData(); fd2.append('file', new Blob(['email,name,ticket_type\nx@example.com,Xan Poole,General\n'], { type: 'text/csv' }), 'a.csv');
  expect('import beyond remaining -> 409 sold_out', await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, { token: owner.token, form: fd2 }), 409, 'sold_out');
}
{
  // event that starts in ~6 s: order before, then after start: pay ok? order -> sales_closed, waitlist -> sales_closed, cancel -> no promotion
  const owner = await reg('Owner Soon'); const org = await mkOrg(owner.token);
  const startMs = Date.now() + 7000;
  const ev = await mkEvent(owner.token, org.id, { starts_at_local: torontoLocal(startMs), ends_at_local: torontoLocal(startMs + 3600000) });
  const tt = await mkTT(owner.token, org.id, ev.id, { quantity: 2 }); await publish(owner.token, org.id, ev.id);
  const b = await reg('Buyer Soon'); const w = await reg('Waiter Soon'); const b2 = await reg('Buyer Late');
  const o1 = await order(b.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]); const o2 = await order(b.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  expect('order before start', o1, 201); expect('order 2 before start', o2, 201);
  expect('join before start', await api('POST', W(ev.id, tt.id), { token: w.token }), 201);
  await sleep(Math.max(0, Date.parse(ev.starts_at) - Date.now()) + 1200);
  expect('order after start -> 409 sales_closed', await order(b2.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]), 409, 'sales_closed');
  expect('order after start, over max -> 400 first', await order(b2.token, ev.id, [{ ticket_type_id: tt.id, quantity: 11 }]), 400, 'max_per_order_exceeded');
  expect('join after start -> 409 sales_closed', await api('POST', W(ev.id, tt.id), { token: b2.token }), 409, 'sales_closed');
  const p = await pay(b.token, o1.body.order.id); console.log('pay a held order after the event started:', p.status, p.code ?? '');
  const c = await api('POST', `/api/orders/${o2.body.order.id}/cancel`, { token: b.token }); console.log('cancel a held order after start:', c.status, c.code ?? '');
  await sleep(1500);
  console.log('waiter orders after start-release:', (await api('GET', '/api/me/orders', { token: w.token })).body.items.length, 'waitlist/me:', (await api('GET', W(ev.id, tt.id) + '/me', { token: w.token })).status);
  expect('public detail still 200 after start', await api('GET', `/api/events/${ev.id}`), 200);
  if (p.status === 200) { const r = await api('POST', `/api/orgs/${org.id}/orders/${o1.body.order.id}/refunds`, { token: owner.token, body: { ticket_ids: [p.body.tickets[0].id] }, headers: { 'idempotency-key': key() } }); expect('refund after start ok', r, 201); }
  expect('cancel started event ok', await api('POST', `/api/orgs/${org.id}/events/${ev.id}/cancel`, { token: owner.token }), 200);
}
summary();
