// Confirms two ruled fixes on the running API: D31 (a refund of an order with no
// tickets answers 409 invalid_order_state) and V15 (a JSON null body counts as empty
// on routes that take no body).
import { api, reg, mkEvent, mkTT, setup, order, pay, buy, key, check, expect, summary } from './lib.mjs';
const J = { 'content-type': 'application/json' };
const { owner, org, event, ticketType } = await setup({ quantity: 20 });
const b = await reg('Buyer Fix'); const R = (oid, body, k = key()) => api('POST', `/api/orgs/${org.id}/orders/${oid}/refunds`, { token: owner.token, body, headers: { 'idempotency-key': k } });
const paid = await buy(b.token, event.id, ticketType.id, 2); const other = await buy(b.token, event.id, ticketType.id, 1);
const pend = (await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }])).body.order;
const canc = (await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }])).body.order; await api('POST', `/api/orders/${canc.id}/cancel`, { token: b.token });
for (const [n, o] of [['pending', pend], ['cancelled', canc]]) {
  expect(`D31 ${n} order, unknown ticket -> 409 invalid_order_state`, await R(o.id, { ticket_ids: [crypto.randomUUID()] }), 409, 'invalid_order_state');
  expect(`D31 ${n} order, another order's ticket -> 409 invalid_order_state`, await R(o.id, { ticket_ids: [other.tickets[0].id] }), 409, 'invalid_order_state');
  expect(`D31 ${n} order, empty list -> 400 (shape first)`, await R(o.id, { ticket_ids: [] }), 400, 'validation_error');
  expect(`D31 ${n} order, repeated id -> 400`, await R(o.id, { ticket_ids: [other.tickets[0].id, other.tickets[0].id] }), 400, 'validation_error');
  expect(`D31 ${n} order, no key -> 400`, await api('POST', `/api/orgs/${org.id}/orders/${o.id}/refunds`, { token: owner.token, body: { ticket_ids: [crypto.randomUUID()] } }), 400, 'validation_error');
}
expect('D31 paid order, another order\'s ticket -> 400 (unchanged)', await R(paid.order.id, { ticket_ids: [other.tickets[0].id] }), 400, 'validation_error');
expect('D31 paid order, unknown ticket -> 400 (unchanged)', await R(paid.order.id, { ticket_ids: [crypto.randomUUID()] }), 400, 'validation_error');
const rk = key(); const r1 = await R(paid.order.id, { ticket_ids: paid.tickets.map((t) => t.id) }, rk); expect('refund both tickets', r1, 201);
expect('D31 refunded order, another order\'s ticket -> 400 before the state', await R(paid.order.id, { ticket_ids: [other.tickets[0].id] }), 400, 'validation_error');
expect('D31 refunded order, its own tickets, new key -> 409 invalid_order_state', await R(paid.order.id, { ticket_ids: [paid.tickets[0].id] }), 409, 'invalid_order_state');
expect('D31 refunded order, used key with a different list -> idempotency_conflict', await R(paid.order.id, { ticket_ids: [paid.tickets[0].id] }, rk), 409, 'idempotency_conflict');
const rp = await R(paid.order.id, { ticket_ids: paid.tickets.map((t) => t.id).reverse() }, rk); check('exact replay still answers the stored 201', rp.status === 201 && JSON.stringify(rp.body) === JSON.stringify(r1.body), `${rp.status} ${rp.code}`);
check('nothing changed on the unpaid orders', (await api('GET', `/api/orders/${pend.id}`, { token: b.token })).body.order.status === 'pending');
// V15
const ev2 = await mkEvent(owner.token, org.id); await mkTT(owner.token, org.id, ev2.id); const P = `/api/orgs/${org.id}/events/${ev2.id}`;
for (const raw of ['[]', '"x"', '0', 'true', '{"a":1}', '{', '﻿']) expect(`V15 publish with body ${JSON.stringify(raw)} -> 400`, await api('POST', `${P}/publish`, { token: owner.token, headers: J, raw }), 400, 'validation_error');
check('refused bodies changed nothing (still draft)', (await api('GET', P, { token: owner.token })).body.event.status === 'draft');
const pb = await api('POST', `${P}/publish`, { token: owner.token, headers: J, raw: 'null' }); check('V15 null body publishes', pb.status === 200 && pb.body.event.status === 'published', `${pb.status} ${pb.code}`);
const oc = await api('POST', `/api/orders/${pend.id}/cancel`, { token: b.token, headers: J, raw: ' null\n' }); check('V15 null body (with whitespace) cancels an order', oc.status === 200 && oc.body.order.status === 'cancelled', `${oc.status} ${oc.code}`);
const ec = await api('POST', `${P}/cancel`, { token: owner.token, headers: J, raw: 'null' }); check('V15 null body cancels an event', ec.status === 200 && ec.body.event.status === 'cancelled', `${ec.status} ${ec.code}`);
expect('null on a route that takes a JSON body stays 400', await api('POST', '/api/orgs', { token: owner.token, headers: J, raw: 'null' }), 400, 'validation_error');
summary();
