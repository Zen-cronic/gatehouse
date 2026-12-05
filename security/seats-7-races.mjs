// Seats scenario 7: further attacks on seat holding.
//
//   The same seat through two lines, overlapping orders at the same moment
//   under different idempotency keys and from different users, one key replayed
//   at once with the seats reordered, one key reused for other seats, the
//   max_per_order count, and an unseated type sent seats.
//   Pass: a seat is never held or sold twice; every request gets a normal
//   answer (no 5xx, no timeout).
//
//   BASE_URL=http://localhost:8191 node security/seats-7-races.mjs

import { api, fx, check, summary, show, seatedEvent, seatMap, mapString, order, randomUUID } from './seats-common.mjs';

const N = 20;
const labels = Array.from({ length: 12 }, (_, i) => `C${i + 1}`);
const s = await seatedEvent(labels, { extra: { max_per_order: 3 } });
const buyer = await fx.registerUser();
const line = (seats) => [{ ticket_type_id: s.tt.id, seats }];
const cancel = (res, token = buyer.token) => res.status === 201 && api('POST', `/api/orders/${res.body.order.id}/cancel`, { token });

// Same seat through two lines of the same type.
{
  const res = await order(buyer.token, s.ev.id, [{ ticket_type_id: s.tt.id, seats: ['C1'] }, { ticket_type_id: s.tt.id, seats: ['c1'] }]);
  check('same seat in two lines -> 400 validation_error', res.status === 400 && res.body?.error?.code === 'validation_error', show(res));
  await cancel(res);
}
// max_per_order counts seats, across lines.
{
  const r1 = await order(buyer.token, s.ev.id, line(['C1', 'C2', 'C3', 'C4']));
  check('4 seats with max_per_order 3 -> 400 max_per_order_exceeded', r1.status === 400 && r1.body?.error?.code === 'max_per_order_exceeded', show(r1));
  await cancel(r1);
  const r2 = await order(buyer.token, s.ev.id, [{ ticket_type_id: s.tt.id, seats: ['C1', 'C2'] }, { ticket_type_id: s.tt.id, seats: ['C3', 'C4'] }]);
  check('2 + 2 seats over two lines with max_per_order 3 -> 400 max_per_order_exceeded', r2.status === 400 && r2.body?.error?.code === 'max_per_order_exceeded', show(r2));
  await cancel(r2);
  const r3 = await order(buyer.token, s.ev.id, [{ ticket_type_id: s.tt.id, seats: ['C1'], quantity: 1 }]);
  check('seats plus quantity on a seated line -> 400', r3.status === 400, show(r3));
  await cancel(r3);
  const r4 = await order(buyer.token, s.ev.id, [{ ticket_type_id: s.tt.id, quantity: 2 }]);
  check('quantity on a seated type -> 400 validation_error', r4.status === 400 && r4.body?.error?.code === 'validation_error', show(r4));
  await cancel(r4);
}
// Unseated type sent seats.
{
  const plain = await fx.setupPublishedEvent({ quantity: 5 });
  const res = await order(buyer.token, plain.event.id, [{ ticket_type_id: plain.ticketType.id, seats: ['A1'] }]);
  check('seats on an unseated type -> 400 validation_error', res.status === 400 && res.body?.error?.code === 'validation_error', show(res));
  await cancel(res);
}
check('seat map clean after the line checks', mapString((await seatMap(s.ev.id, s.tt.id)).items).split(',').every((x) => x.endsWith(':available')));

// N users race for C5 at the same moment, each with its own key.
{
  const users = await Promise.all(Array.from({ length: N }, () => fx.registerUser()));
  const t0 = Date.now();
  const res = await Promise.all(users.map((u) => order(u.token, s.ev.id, line(['C5']))));
  const ms = Date.now() - t0;
  const wins = res.filter((r) => r.status === 201).length;
  const unavail = res.filter((r) => r.status === 409 && r.body?.error?.code === 'seat_unavailable').length;
  const bad = res.filter((r) => r.status >= 500);
  check(`${N} users race for one seat: exactly one 201, ${N - 1} seat_unavailable, no 5xx (${ms} ms)`, wins === 1 && unavail === N - 1 && bad.length === 0, `wins ${wins} unavailable ${unavail} 5xx ${bad.length} ${bad[0] ? show(bad[0]) : ''}`);
}
// One user, N different keys, overlapping seat sets at once.
{
  const sets = Array.from({ length: N }, (_, i) => [labels[5 + (i % 3)], labels[6 + (i % 3)]]); // C6..C9 overlapping pairs
  const res = await Promise.all(sets.map((seats) => order(buyer.token, s.ev.id, line(seats))));
  const won = res.filter((r) => r.status === 201).flatMap((r) => r.body.order.items[0].seats);
  const dup = won.length !== new Set(won).size;
  const bad = res.filter((r) => r.status >= 500 || (r.status !== 201 && r.status !== 409));
  const map = mapString((await seatMap(s.ev.id, s.tt.id)).items);
  check(`one user, ${N} keys, overlapping pairs: no seat held twice, only 201/409`, !dup && bad.length === 0, `won ${won.join(',')} odd ${bad.map(show).join(' ; ')}`);
  const heldCount = (map.match(/:held/g) || []).length;
  check('held seats on the map equal seats in winning orders', heldCount === won.length + 1, `map ${map}, won ${won.length} (+1 from race above)`);
}
// One key replayed at once with the seats reordered: exactly one order.
{
  const key = randomUUID();
  const res = await Promise.all(Array.from({ length: N }, (_, i) => order(buyer.token, s.ev.id, line(i % 2 ? ['C10', 'C11'] : ['c11', 'c10']), key)));
  const ids = new Set(res.filter((r) => r.status === 201).map((r) => r.body.order.id));
  const bad = res.filter((r) => r.status !== 201 && !(r.status === 409 && r.body?.error?.code === 'idempotency_conflict'));
  check(`same key x${N} at once, seats reordered and case changed: one order, no 5xx`, ids.size === 1 && res.every((r) => r.status < 500), `orders ${ids.size} statuses ${[...new Set(res.map((r) => r.status))]}`);
  if (bad.length) console.log(`NOTE replay statuses other than 201: ${bad.slice(0, 2).map(show).join(' ; ')}`);
  const conflicts = res.filter((r) => r.status === 409).length;
  check('reordered seats in a replay are not an idempotency conflict', conflicts === 0, `${conflicts} of ${N} got 409`);
  // Same key, different seats -> idempotency_conflict, C12 untouched.
  const diff = await order(buyer.token, s.ev.id, line(['C12']), key);
  const map = mapString((await seatMap(s.ev.id, s.tt.id)).items);
  check('same key, other seat -> 409 idempotency_conflict, C12 stays available', diff.status === 409 && diff.body?.error?.code === 'idempotency_conflict' && map.includes('C12:available'), `${show(diff)} map ${map}`);
}
// Pay and cancel the same order at once: the seat ends up either sold or available, never both or lost.
{
  const r = await order(buyer.token, s.ev.id, line(['C12']));
  const [p, c] = await Promise.all([fx.payOrder(buyer.token, r.body.order.id), api('POST', `/api/orders/${r.body.order.id}/cancel`, { token: buyer.token })]);
  const map = mapString((await seatMap(s.ev.id, s.tt.id)).items);
  const final = (await api('GET', `/api/orders/${r.body.order.id}`, { token: buyer.token })).body.order.status;
  const consistent = (final === 'paid' && map.includes('C12:sold')) || (final === 'cancelled' && map.includes('C12:available'));
  check(`pay and cancel at once: order ${final} and seat state agree, no 5xx`, consistent && p.status < 500 && c.status < 500, `pay ${p.status} cancel ${c.status} final ${final} map ${map}`);
}
summary('seats-7-races');
