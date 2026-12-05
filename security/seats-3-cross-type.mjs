// Seats scenario 3: a seat label that belongs to another ticket type (same
// event, another event, another organisation) sent in an order line.
//
//   Pass: the order never holds or reveals a seat of the other ticket type;
//   the error for a foreign label looks the same as for a label that exists
//   nowhere.
//
//   BASE_URL=http://localhost:8191 node security/seats-3-cross-type.mjs

import { api, fx, check, summary, show, seatTT, seatedEvent, seatMap, mapString, order } from './seats-common.mjs';

// Event 1 (org 1): T1 = A1..A3, T2 = Q1, Q2 and also A1 (same label, other type).
const e1 = await seatedEvent(['A1', 'A2', 'A3'], { publish: false });
const t2res = await seatTT(e1.owner.token, e1.org, e1.ev, ['Q1', 'Q2', 'A1']);
const t2 = t2res.body.ticket_type;
await fx.publishEvent(e1.owner.token, e1.org.id, e1.ev.id);
// Event 2 in the same org, and event 3 in another org.
const e2 = await seatedEvent(['R1', 'R2'], { owner: e1.owner, org: e1.org });
const e3 = await seatedEvent(['S1', 'S2']);
// A draft event in org 1 with a seated type.
const e4 = await seatedEvent(['D1'], { owner: e1.owner, org: e1.org, publish: false });

const buyer = await fx.registerUser();
const maps = async () => [
  mapString((await seatMap(e1.ev.id, e1.tt.id)).items),
  mapString((await seatMap(e1.ev.id, t2.id)).items),
  mapString((await seatMap(e2.ev.id, e2.tt.id)).items),
  mapString((await seatMap(e3.ev.id, e3.tt.id)).items),
  mapString((await seatMap(e4.ev.id, e4.tt.id, e1.owner.token)).items),
].join(' | ');
const before = await maps();

const leakFree = (res, ids) => !ids.some((id) => res.text.includes(id));
const foreignIds = [t2.id, e2.ev.id, e2.tt.id, e3.ev.id, e3.tt.id, e3.org.id, e4.ev.id, e4.tt.id];

// Reference: a label that exists nowhere.
const nowhere = await order(buyer.token, e1.ev.id, [{ ticket_type_id: e1.tt.id, seats: ['NOPE9'] }]);
check('unknown label -> 400 validation_error', nowhere.status === 400 && nowhere.body?.error?.code === 'validation_error', show(nowhere));
const sameShape = (res, label) => res.status === nowhere.status && res.body?.error?.code === nowhere.body?.error?.code
  && (res.body?.error?.message ?? '').replaceAll(label, 'X') === (nowhere.body?.error?.message ?? '').replaceAll('NOPE9', 'X');

const cases = [
  ['T1 line with a T2-only label (same event)', e1.ev.id, [{ ticket_type_id: e1.tt.id, seats: ['Q1'] }], 'Q1'],
  ['T1 line with a label of event 2 (same org)', e1.ev.id, [{ ticket_type_id: e1.tt.id, seats: ['R1'] }], 'R1'],
  ['T1 line with a label of another org', e1.ev.id, [{ ticket_type_id: e1.tt.id, seats: ['S1'] }], 'S1'],
  ['T1 line with a label of a draft event', e1.ev.id, [{ ticket_type_id: e1.tt.id, seats: ['D1'] }], 'D1'],
];
for (const [name, evId, items, label] of cases) {
  const res = await order(buyer.token, evId, items);
  check(`${name}: same answer as an unknown label`, sameShape(res, label) && leakFree(res, foreignIds), show(res));
  if (res.status === 201) await api('POST', `/api/orders/${res.body.order.id}/cancel`, { token: buyer.token });
}

// Ticket type id of another event / org / draft in event 1's order route.
for (const [name, ttId, label] of [['event 2 ticket type in event 1 route', e2.tt.id, 'R1'], ['other org ticket type in event 1 route', e3.tt.id, 'S1'], ['draft event ticket type in event 1 route', e4.tt.id, 'D1']]) {
  const res = await order(buyer.token, e1.ev.id, [{ ticket_type_id: ttId, seats: [label] }]);
  check(`${name} -> 400, no hold`, res.status === 400 && leakFree(res, foreignIds), show(res));
  if (res.status === 201) await api('POST', `/api/orders/${res.body.order.id}/cancel`, { token: buyer.token });
}
// Draft event's own order route with its seat.
{
  const res = await order(buyer.token, e4.ev.id, [{ ticket_type_id: e4.tt.id, seats: ['D1'] }]);
  check('order on a draft event with its seat -> 404', res.status === 404, show(res));
}
check('seat maps unchanged after foreign-label orders', (await maps()) === before, `before ${before}\n     after  ${await maps()}`);

// A1 exists in both T1 and T2: ordering T1's A1 must hold T1's seat only.
{
  const res = await order(buyer.token, e1.ev.id, [{ ticket_type_id: e1.tt.id, seats: ['a1'] }]);
  const t1map = mapString((await seatMap(e1.ev.id, e1.tt.id)).items);
  const t2map = mapString((await seatMap(e1.ev.id, t2.id)).items);
  check('T1 "A1" holds T1 A1 only, T2 A1 stays available', res.status === 201 && t1map.startsWith('A1:held') && t2map.includes('A1:available'), `${show(res)}\n     T1 ${t1map} T2 ${t2map}`);
  // And T2's A1 can still be bought by someone else.
  const other = await fx.registerUser();
  const res2 = await order(other.token, e1.ev.id, [{ ticket_type_id: t2.id, seats: ['A1'] }]);
  check('T2 "A1" still orderable while T1 "A1" is held', res2.status === 201, show(res2));
  // Held seat in T1: a second buyer asking T1 A1 gets seat_unavailable with no holder detail.
  const third = await fx.registerUser();
  const res3 = await order(third.token, e1.ev.id, [{ ticket_type_id: e1.tt.id, seats: ['A1'] }]);
  const noLeak = res.status === 201 && !res3.text.includes(res.body.order.id) && !res3.text.includes(buyer.email) && !res3.text.includes(buyer.user.id);
  check('T1 A1 again -> 409 seat_unavailable without holder detail', res3.status === 409 && res3.body?.error?.code === 'seat_unavailable' && noLeak, show(res3));
  // Mixed order: T1 free seat + T1 held seat -> nothing held.
  const res4 = await order(third.token, e1.ev.id, [{ ticket_type_id: e1.tt.id, seats: ['A2', 'A1'] }]);
  const t1after = mapString((await seatMap(e1.ev.id, e1.tt.id)).items);
  check('A2 + held A1 -> 409, A2 not held (all or nothing)', res4.status === 409 && t1after.includes('A2:available'), `${show(res4)} T1 ${t1after}`);
}
summary('seats-3-cross-type');
