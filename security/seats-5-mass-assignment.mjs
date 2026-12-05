// Seats scenario 5: mass assignment through every write route that touches
// seats (ticket type create and PATCH, order create, pay, cancel, refund,
// waitlist).
//
//   Pass: the server refuses or ignores fields that would set a seat's status
//   or holder, or seated/remaining/held/sold/seat/seat_id, and the seat map only
//   changes the way the legitimate part of the request says.
//
//   BASE_URL=http://localhost:8191 node security/seats-5-mass-assignment.mjs

import { api, fx, check, summary, show, seatedEvent, seatMap, mapString, order, ttPath, randomUUID } from './seats-common.mjs';

const owner = await fx.registerUser();
const org = await fx.createOrg(owner.token, { name: 'Lakeshore Stage Company' });
const ev = await fx.createEvent(owner.token, org.id);
const tp = ttPath(org, ev);

// Ticket type create with extra fields.
const extras = { seated: false, remaining: 0, held: 3, sold: 3, status: 'sold', holder: 'someone@example.org', seat_status: 'sold', seat_map: [{ label: 'A1', status: 'sold' }] };
const c1 = await api('POST', tp, { token: owner.token, body: { name: 'Stalls', price_cents: 1000, seats: ['A1', 'A2', 'A3', 'A4'], ...extras } });
let tt = c1.body?.ticket_type;
if (c1.status === 400) console.log(`NOTE create with extras refused: ${c1.body?.error?.message}`);
check('create seated with seated:false, remaining:0, sold... -> refused or ignored (seated true, remaining 4)', c1.status === 400 || (c1.status === 201 && tt.seated === true && tt.remaining === 4 && tt.quantity === 4), show(c1));
const c2 = await api('POST', tp, { token: owner.token, body: { name: 'GA', price_cents: 1000, quantity: 3, seated: true } });
check('create unseated with seated:true -> refused or ignored (seated false)', c2.status === 400 || (c2.status === 201 && c2.body.ticket_type.seated === false), show(c2));
const plain = c2.status === 201 ? c2.body.ticket_type : await fx.createTicketType(owner.token, org.id, ev.id, { quantity: 3 });
const c3 = await api('POST', tp, { token: owner.token, body: { name: 'Objs', price_cents: 1000, seats: [{ label: 'X1', status: 'sold', holder: 'a@example.org' }] } });
check('create with seat objects carrying status/holder -> 400', c3.status === 400, show(c3));

if (!tt) tt = (await api('POST', tp, { token: owner.token, body: { name: 'Stalls', price_cents: 1000, seats: ['A1', 'A2', 'A3', 'A4'] } })).body.ticket_type;
await fx.publishEvent(owner.token, org.id, ev.id);
const map0 = mapString((await seatMap(ev.id, tt.id)).items);

// PATCH a seated type.
const pPath = `${tp}/${tt.id}`;
for (const [name, body, want] of [
  ['PATCH seats', { seats: ['A1', 'B1'] }, 400],
  ['PATCH quantity', { quantity: 10 }, 400],
  ['PATCH seated:false', { seated: false }, 'ignore'],
  ['PATCH remaining/held/sold', { remaining: 0, held: 2, sold: 2 }, 'ignore'],
  ['PATCH seat statuses', { seat_status: { A1: 'sold' }, seat_map: [{ label: 'A1', status: 'sold', holder: 'x@example.org' }] }, 'ignore'],
  ['PATCH seat/seat_id', { seat: 'A1', seat_id: 'A1', status: 'sold' }, 'ignore'],
  ['PATCH name + seated:false', { name: 'Stalls renamed', seated: false }, 'ignore'],
]) {
  const res = await api('PATCH', pPath, { token: owner.token, body });
  const after = mapString((await seatMap(ev.id, tt.id)).items);
  const ttNow = (await api('GET', `/api/events/${ev.id}`)).body.ticket_types.find((t) => t.id === tt.id);
  const ok = (want === 400 ? res.status === 400 : (res.status === 400 || res.status === 200)) && after === map0 && ttNow.seated === true && ttNow.remaining === 4 && ttNow.quantity === 4;
  check(`${name} -> ${want === 400 ? '400' : 'refused or ignored'}, seat map and counts unchanged`, ok, `${show(res)}\n     map ${after} seated ${ttNow.seated} remaining ${ttNow.remaining} quantity ${ttNow.quantity}`);
}
// PATCH an unseated type with seats: must not turn it seated.
{
  const res = await api('PATCH', `${tp}/${plain.id}`, { token: owner.token, body: { seats: ['N1', 'N2'] } });
  const now = (await api('GET', `/api/events/${ev.id}`)).body.ticket_types.find((t) => t.id === plain.id);
  check('PATCH unseated with seats -> refused or ignored, stays unseated', (res.status === 400 || res.status === 200) && now.seated === false, `${show(res)} seated ${now.seated}`);
}

// Order create with extra fields.
const buyer = await fx.registerUser();
const o1 = await order(buyer.token, ev.id, [{ ticket_type_id: tt.id, seats: ['A1'], status: 'sold', seat: 'A2', seat_id: 'A3', held: ['A4'], sold: ['A4'], holder_email: 'other@example.org' }], randomUUID(), { status: 'paid', total_cents: 0, seat: 'A2', seats: ['A3'], tickets: [{ seat: 'A4', code: 'x' }], user_id: owner.user.id });
let map1 = mapString((await seatMap(ev.id, tt.id)).items);
const o1ok = o1.status === 400 || (o1.status === 201 && o1.body.order.status === 'pending' && o1.body.order.total_cents === 1000 && o1.body.order.user_id === buyer.user.id && map1 === 'A1:held,A2:available,A3:available,A4:available');
check('order create with status/seat/seat_id/held/sold/tickets/user_id -> refused or ignored (only A1 held, pending, full price)', o1ok, `${show(o1)}\n     map ${map1}`);
const orderId = o1.status === 201 ? o1.body.order.id : (await order(buyer.token, ev.id, [{ ticket_type_id: tt.id, seats: ['A1'] }])).body.order.id;
map1 = mapString((await seatMap(ev.id, tt.id)).items);

// Pay with extra fields.
const pay = await api('POST', `/api/orders/${orderId}/pay`, { token: buyer.token, body: { card_number: '4242424242424242', seats: ['A2'], seat: 'A3', items: [{ ticket_type_id: tt.id, seats: ['A4'] }], status: 'sold' } });
const map2 = mapString((await seatMap(ev.id, tt.id)).items);
const seatsOnTickets = (pay.body?.tickets || []).map((t) => t.seat).join(',');
check('pay with seats/seat/items -> refused or ignored (A1 sold, ticket seat A1 only)', (pay.status === 400 && map2 === map1) || (pay.status === 200 && seatsOnTickets === 'A1' && map2 === 'A1:sold,A2:available,A3:available,A4:available'), `${show(pay)}\n     map ${map2}`);
if (pay.status === 400) {
  console.log(`NOTE pay with extras refused: ${pay.body?.error?.message}`);
  await fx.payOrder(buyer.token, orderId);
}

// Cancel with extra fields on a second order.
const o2 = await order(buyer.token, ev.id, [{ ticket_type_id: tt.id, seats: ['A2'] }]);
const can = await api('POST', `/api/orders/${o2.body.order.id}/cancel`, { token: buyer.token, body: { seats: ['A1'], keep_seats: true, status: 'held', seat: 'A2' } });
const map3 = mapString((await seatMap(ev.id, tt.id)).items);
check('cancel with seats/keep_seats/status -> A2 freed, A1 still sold', (can.status === 200 || can.status === 400) && (can.status === 400 ? map3.includes('A2:held') : map3 === 'A1:sold,A2:available,A3:available,A4:available'), `${show(can)}\n     map ${map3}`);
if (can.status === 400) console.log(`NOTE cancel with extras refused: ${can.body?.error?.message}`);
if (can.status === 400) await api('POST', `/api/orders/${o2.body.order.id}/cancel`, { token: buyer.token });

// Refund with extra fields: buy A2+A3, refund A2's ticket while naming A3 in extra fields.
const o3 = await fx.buyTickets(buyer.token, ev.id, tt.id).catch(() => null); // unseated buy must fail for a seated type
check('buying a seated type with quantity -> 400 (not a silent seat pick)', o3 === null);
const o4 = await order(buyer.token, ev.id, [{ ticket_type_id: tt.id, seats: ['A2', 'A3'] }]);
const paid4 = await fx.payOrder(buyer.token, o4.body.order.id);
const tA2 = paid4.body.tickets.find((t) => t.seat === 'A2');
const ref = await api('POST', `/api/orgs/${org.id}/orders/${o4.body.order.id}/refunds`, { token: owner.token, body: { ticket_ids: [tA2.id], seats: ['A3'], seat: 'A3', release_seats: ['A1', 'A3'] }, headers: { 'Idempotency-Key': randomUUID() } });
const map4 = mapString((await seatMap(ev.id, tt.id)).items);
check('refund with seats/seat/release_seats -> only A2 freed', (ref.status === 201 && map4 === 'A1:sold,A2:available,A3:sold,A4:available') || (ref.status === 400 && map4 === 'A1:sold,A2:sold,A3:sold,A4:available'), `${show(ref)}\n     map ${map4}`);
if (ref.status === 400) console.log(`NOTE refund with extras refused: ${ref.body?.error?.message}`);

// Waitlist: sell out a 2-seat type, join with a seat request, refund W1, the promoted order must be W1.
const w = await seatedEvent(['W1', 'W2']);
const wb = await fx.registerUser();
const wo = await order(wb.token, w.ev.id, [{ ticket_type_id: w.tt.id, seats: ['W1', 'W2'] }]);
const wp = await fx.payOrder(wb.token, wo.body.order.id);
const waiter = await fx.registerUser();
const join = await api('POST', `/api/events/${w.ev.id}/ticket-types/${w.tt.id}/waitlist`, { token: waiter.token, body: { seats: ['W2'], seat: 'W2', position: 0 } });
check('waitlist join with seats/seat/position -> 201 position 1 (extras ignored) or 400', (join.status === 201 && join.body.position === 1) || join.status === 400, show(join));
if (join.status !== 201) await api('POST', `/api/events/${w.ev.id}/ticket-types/${w.tt.id}/waitlist`, { token: waiter.token });
const tW1 = wp.body.tickets.find((t) => t.seat === 'W1');
await api('POST', `/api/orgs/${w.org.id}/orders/${wo.body.order.id}/refunds`, { token: w.owner.token, body: { ticket_ids: [tW1.id] }, headers: { 'Idempotency-Key': randomUUID() } });
const mine = await api('GET', '/api/me/orders', { token: waiter.token });
const promoted = mine.body?.items?.[0];
const wmap = mapString((await seatMap(w.ev.id, w.tt.id)).items);
check('waitlist promotion takes the freed seat W1, not the requested W2', promoted && JSON.stringify(promoted.items?.[0]?.seats) === '["W1"]' && wmap === 'W1:held,W2:sold', `promoted ${JSON.stringify(promoted?.items)} map ${wmap}`);
summary('seats-5-mass-assignment');
