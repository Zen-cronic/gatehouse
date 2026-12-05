import { api, reg, mkOrg, mkEvent, mkTT, publish, setup, order, pay, buy, addMember, key, uniq, check, expect, summary, local, sleep } from './lib.mjs';
const ledger = (t, o) => api('GET', `/api/orgs/${o}/ledger`, { token: t });
const pubTT = async (ev, tt) => (await api('GET', `/api/events/${ev}`)).body.ticket_types.find((x) => x.id === tt);
{
  // free + paid mix, free order, ledger untouched by free
  const { owner, org, event, ticketType } = await setup({ quantity: 10 });
  const free = await mkTT(owner.token, org.id, event.id, { name: 'Comp', price_cents: 0, quantity: 5 });
  const b = await reg('Buyer One');
  const f = await order(b.token, event.id, [{ ticket_type_id: free.id, quantity: 2 }]);
  expect('free order 201', f, 201); check('free order paid with 2 tickets', f.body?.order?.status === 'paid' && f.body?.tickets?.length === 2 && f.body?.order?.total_cents === 0, JSON.stringify(f.body?.order));
  check('free tickets holder_email is buyer', f.body?.tickets?.every((t) => t.holder_email === b.email && t.status === 'valid'));
  const l0 = await ledger(owner.token, org.id); check('free order: no ledger entry', l0.body.items.length === 0 && l0.body.summary.gross_cents === 0, JSON.stringify(l0.body));
  expect('pay free order -> 409', await pay(b.token, f.body.order.id), 409, 'invalid_order_state');
  expect('cancel free order -> 409', await api('POST', `/api/orders/${f.body.order.id}/cancel`, { token: b.token }), 409, 'invalid_order_state');
  const k = key(); const m = await order(b.token, event.id, [{ ticket_type_id: free.id, quantity: 1 }, { ticket_type_id: ticketType.id, quantity: 2 }, { ticket_type_id: free.id, quantity: 1 }], k);
  expect('mixed order 201', m, 201); check('mixed order pending, total 5000, no tickets', m.body?.order?.status === 'pending' && m.body?.order?.total_cents === 5000 && m.body?.tickets?.length === 0, JSON.stringify(m.body?.order));
  console.log('items for split lines:', JSON.stringify(m.body?.order?.items));
  check('expires_at ~ now+600s', Math.abs(Date.parse(m.body.order.expires_at) - Date.now() - 600000) < 5000, m.body.order.expires_at);
  check('remaining free 2, paid 8', (await pubTT(event.id, free.id)).remaining === 1 && (await pubTT(event.id, ticketType.id)).remaining === 8, `${(await pubTT(event.id, free.id)).remaining} ${(await pubTT(event.id, ticketType.id)).remaining}`);
  // replay with different split
  const rp = await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }, { ticket_type_id: free.id, quantity: 2 }, { ticket_type_id: ticketType.id, quantity: 1 }], k);
  check('replay split differently -> same 201 body', rp.status === 201 && JSON.stringify(rp.body) === JSON.stringify(m.body), `${rp.status} ${rp.code}`);
  // 400s before 409s in combination
  expect('max exceeded AND sold out -> 400 max', await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 11 }]), 400, 'max_per_order_exceeded');
  expect('split lines exceed max', await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 6 }, { ticket_type_id: ticketType.id, quantity: 5 }]), 400, 'max_per_order_exceeded');
  expect('unknown tt AND short stock -> 400', await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 9 }, { ticket_type_id: crypto.randomUUID(), quantity: 1 }]), 400, 'validation_error');
  expect('items [] -> 400', await order(b.token, event.id, []), 400, 'validation_error');
  expect('no key AND sold out -> 400', await api('POST', `/api/events/${event.id}/orders`, { token: b.token, body: { items: [{ ticket_type_id: ticketType.id, quantity: 9 }] } }), 400, 'validation_error');
  expect('all-or-nothing: one line short', await order(b.token, event.id, [{ ticket_type_id: free.id, quantity: 1 }, { ticket_type_id: ticketType.id, quantity: 9 }]), 409, 'sold_out');
  check('nothing held after sold_out', (await pubTT(event.id, free.id)).remaining === 1 && (await pubTT(event.id, ticketType.id)).remaining === 8);
  // key non-printable / 255 / 256
  expect('key with tab -> 400', await api('POST', `/api/events/${event.id}/orders`, { token: b.token, body: { items: [{ ticket_type_id: free.id, quantity: 1 }] }, headers: { 'idempotency-key': 'a\tb' } }), 400, 'validation_error');
  // failed key not used up: sold_out then valid with same key
  const k2 = key(); expect('sold_out with k2', await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 9 }], k2), 409, 'sold_out');
  expect('k2 reusable after failure', await order(b.token, event.id, [{ ticket_type_id: free.id, quantity: 1 }], k2), 201);
  // pay precedence: staff(403) > invalid card(400); stranger 404
  const st = await reg('Staff Two'); await addMember(owner.token, org.id, st.email, 'staff'); const stranger = await reg('Stranger');
  expect('staff pays other order w/ bad card -> 403', await pay(st.token, m.body.order.id, 'nope'), 403, 'forbidden');
  expect('owner cancels other order -> 403', await api('POST', `/api/orders/${m.body.order.id}/cancel`, { token: owner.token }), 403, 'forbidden');
  expect('stranger pays -> 404', await pay(stranger.token, m.body.order.id), 404, 'not_found');
  expect('stranger reads -> 404', await api('GET', `/api/orders/${m.body.order.id}`, { token: stranger.token }), 404, 'not_found');
  expect('no token pay -> 401', await api('POST', `/api/orders/${m.body.order.id}/pay`, { body: { card_number: 'x' } }), 401, 'unauthenticated');
  expect('declined', await pay(b.token, m.body.order.id, '4000000000000002'), 402, 'payment_declined');
  check('still pending after decline', (await api('GET', `/api/orders/${m.body.order.id}`, { token: b.token })).body.order.status === 'pending');
  expect('card number as number -> 400 invalid_card', await api('POST', `/api/orders/${m.body.order.id}/pay`, { token: b.token, body: { card_number: 4242424242424242 } }), 400, 'invalid_card');
  const [p1, p2, p3] = await Promise.all([pay(b.token, m.body.order.id), pay(b.token, m.body.order.id), pay(b.token, m.body.order.id)]);
  const st3 = [p1, p2, p3].map((x) => x.status).sort().join(','); check('3 parallel pays: one 200, two 409', st3 === '200,409,409', st3);
  const paid = [p1, p2, p3].find((x) => x.status === 200).body;
  check('pay issues one ticket per unit (4)', paid.tickets.length === 4 && new Set(paid.tickets.map((t) => t.code)).size === 4, String(paid.tickets.length));
  check('codes >= 22 chars', paid.tickets.every((t) => t.code.length >= 22), String(paid.tickets[0].code.length));
  const l1 = await ledger(owner.token, org.id); check('one payment entry for the total', l1.body.items.length === 1 && l1.body.items[0].type === 'payment' && l1.body.items[0].amount_cents === 5000 && l1.body.items[0].order_id === m.body.order.id && l1.body.summary.gross_cents === 5000 && l1.body.summary.net_cents === 5000, JSON.stringify(l1.body));
  check('card_last4 only', paid.order.card_last4 === '4242' && !JSON.stringify(paid).includes('4242424242424242'));
  expect('pay paid order w/ declined card -> 409', await pay(b.token, m.body.order.id, '4000000000000002'), 409, 'invalid_order_state');
  expect('cancel paid order -> 409', await api('POST', `/api/orders/${m.body.order.id}/cancel`, { token: b.token }), 409, 'invalid_order_state');
  // me/tickets lists only holder's, me/orders
  const mt = await api('GET', '/api/me/tickets', { token: b.token }); check('me/tickets 6 (2 free + 1 free? + 4)', mt.body.items.length === 7, String(mt.body.items.length));
  const mo = await api('GET', '/api/me/orders?limit=1', { token: b.token }); check('me/orders limit=1 oldest first w/ cursor', mo.body.items.length === 1 && mo.body.items[0].id === f.body.order.id && typeof mo.body.next_cursor === 'string');
  expect('cursor of me/orders on me/tickets -> 400', await api('GET', `/api/me/tickets?cursor=${encodeURIComponent(mo.body.next_cursor)}`, { token: b.token }), 400, 'validation_error');
  expect('limit=101 ok', await api('GET', '/api/me/orders?limit=101', { token: b.token }), 200);
  expect('limit=abc 400', await api('GET', '/api/me/orders?limit=abc', { token: b.token }), 400, 'validation_error');
  // refunds: combos
  const R = (tok, oid, ids, k = key()) => api('POST', `/api/orgs/${org.id}/orders/${oid}/refunds`, { token: tok, body: { ticket_ids: ids }, headers: { 'idempotency-key': k } });
  const paidTk = paid.tickets.filter((t) => t.ticket_type_id === ticketType.id); const freeTk = paid.tickets.filter((t) => t.ticket_type_id === free.id);
  expect('staff refund -> 403', await R(st.token, m.body.order.id, [paidTk[0].id]), 403, 'forbidden');
  expect('buyer refund -> 404', await R(b.token, m.body.order.id, [paidTk[0].id]), 404, 'not_found');
  expect('refund ticket of other order -> 400', await R(owner.token, m.body.order.id, [paidTk[0].id, f.body.tickets[0].id]), 400, 'validation_error');
  expect('refund no key -> 400', await api('POST', `/api/orgs/${org.id}/orders/${m.body.order.id}/refunds`, { token: owner.token, body: { ticket_ids: [paidTk[0].id] } }), 400, 'validation_error');
  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, { token: st.token, body: { code: paidTk[1].code } }); expect('check-in', ci, 200);
  check('checked_in_at set', ci.body?.ticket?.status === 'checked_in' && /Z$/.test(ci.body?.ticket?.checked_in_at || ''));
  expect('refund checked-in + valid -> 409 ticket_checked_in', await R(owner.token, m.body.order.id, [paidTk[0].id, paidTk[1].id]), 409, 'ticket_checked_in');
  check('nothing refunded after failure', (await api('GET', `/api/orders/${m.body.order.id}`, { token: b.token })).body.tickets.filter((t) => t.status === 'void').length === 0);
  const rk = key(); const r1 = await R(owner.token, m.body.order.id, [paidTk[0].id, freeTk[0].id], rk);
  expect('refund paid+free ticket 201', r1, 201); check('refund amount = sum of prices (2500+0)', r1.body?.refund?.amount_cents === 2500 && r1.body?.order?.status === 'partially_refunded', JSON.stringify(r1.body?.refund));
  const r1b = await R(owner.token, m.body.order.id, [freeTk[0].id, paidTk[0].id], rk); check('refund replay (ids reordered) same body', r1b.status === 201 && JSON.stringify(r1b.body) === JSON.stringify(r1.body), `${r1b.status} ${r1b.code}`);
  expect('same refund key, different list -> 409 idempotency_conflict', await R(owner.token, m.body.order.id, [freeTk[1].id], rk), 409, 'idempotency_conflict');
  expect('refund void ticket -> 409 already_refunded', await R(owner.token, m.body.order.id, [paidTk[0].id]), 409, 'already_refunded');
  expect('check-in refunded ticket -> 409 ticket_void', await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, { token: st.token, body: { code: paidTk[0].code } }), 409, 'ticket_void');
  const l2 = await ledger(owner.token, org.id);
  check('ledger after refund: 2 entries, summary', l2.body.items.length === 2 && l2.body.items[1].type === 'refund' && l2.body.items[1].amount_cents === 2500 && l2.body.summary.gross_cents === 5000 && l2.body.summary.refunded_cents === 2500 && l2.body.summary.net_cents === 2500, JSON.stringify(l2.body.summary));
  check('remaining after refund: paid tt 9, free 2... ', (await pubTT(event.id, ticketType.id)).remaining === 9 && (await pubTT(event.id, free.id)).remaining === 1, `${(await pubTT(event.id, ticketType.id)).remaining} ${(await pubTT(event.id, free.id)).remaining}`);
  const lp = await api('GET', `/api/orgs/${org.id}/ledger?limit=1`, { token: owner.token }); check('ledger page 1 summary covers whole org', lp.body.items.length === 1 && lp.body.summary.refunded_cents === 2500 && !!lp.body.next_cursor);
  // refunds on other-state orders (current main vs D31 pending change): report only
  const pend = await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]);
  const rp1 = await R(owner.token, pend.body.order.id, [crypto.randomUUID()]); console.log('refund pending order w/ unknown ticket:', rp1.status, rp1.code);
  const rp2 = await R(owner.token, pend.body.order.id, [paidTk[2]?.id ?? paidTk[0].id]); console.log('refund pending order w/ other order ticket:', rp2.status, rp2.code);
  // event cancel: partially refunded + checked-in + pending + free
  const can = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token }); expect('cancel event', can, 200);
  const om = (await api('GET', `/api/orders/${m.body.order.id}`, { token: b.token })).body; check('after cancel: order refunded, all tickets void', om.order.status === 'refunded' && om.tickets.every((t) => t.status === 'void'), om.order.status);
  check('pending order cancelled by event cancel', (await api('GET', `/api/orders/${pend.body.order.id}`, { token: b.token })).body.order.status === 'cancelled');
  const l3 = await ledger(owner.token, org.id); console.log('ledger after cancel:', JSON.stringify(l3.body.items.map((i) => [i.type, i.amount_cents])), JSON.stringify(l3.body.summary));
  check('after cancel: refunded = every paid ticket price (5000), gross 5000, net 0', l3.body.summary.gross_cents === 5000 && l3.body.summary.refunded_cents === 5000 && l3.body.summary.net_cents === 0, JSON.stringify(l3.body.summary));
  expect('order on cancelled event -> 404', await order(b.token, event.id, [{ ticket_type_id: free.id, quantity: 1 }]), 404, 'not_found');
  expect('refund on cancelled event order -> 409 invalid_order_state', await R(owner.token, m.body.order.id, [paidTk[1].id]), 409, 'invalid_order_state');
  expect('pay cancelled pending -> 409', await pay(b.token, pend.body.order.id), 409, 'invalid_order_state');
  console.log('free order status after event cancel:', (await api('GET', `/api/orders/${f.body.order.id}`, { token: b.token })).body.order.status);
}
summary();
