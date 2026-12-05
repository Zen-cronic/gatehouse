// Reserved seats: orders that are refused, and the rule that a refused order holds nothing (Addendum B, part 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { seatedEvent, orderSeats, postOrder, holdSeats, buySeats, seatStatus, memberTicketType, labels } from '../helpers/seats.mjs';

function allAvailable(map) {
  return Object.values(map).every((s) => s === 'available');
}

const BAD_LINES = [
  ['quantity instead of seats on a seated type', (w) => [{ ticket_type_id: w.seated.id, quantity: 2 }]],
  ['both quantity and seats on a seated type', (w) => [{ ticket_type_id: w.seated.id, seats: ['A1'], quantity: 1 }]],
  ['seats on an unseated type', (w) => [{ ticket_type_id: w.general.id, seats: ['A1'] }]],
  ['an unknown label', (w) => [{ ticket_type_id: w.seated.id, seats: ['A1', 'Z99'] }]],
  ['the same seat twice in one line', (w) => [{ ticket_type_id: w.seated.id, seats: ['A1', 'A1'] }]],
  ['the same seat twice in another case', (w) => [{ ticket_type_id: w.seated.id, seats: ['A1', 'a1'] }]],
  ['the same seat across two lines', (w) => [
    { ticket_type_id: w.seated.id, seats: ['A1', 'A2'] },
    { ticket_type_id: w.seated.id, seats: ['A3', 'a2'] },
  ]],
  ['an empty seats list', (w) => [{ ticket_type_id: w.seated.id, seats: [] }]],
  ['seats as a string', (w) => [{ ticket_type_id: w.seated.id, seats: 'A1' }]],
  ['a seat that is not a string', (w) => [{ ticket_type_id: w.seated.id, seats: [1] }]],
  ['a seated line with neither seats nor quantity', (w) => [{ ticket_type_id: w.seated.id }]],
];

for (const [label, lines] of BAD_LINES) {
  test(`S-E1: ${label} is 400 validation_error and holds nothing`, async () => {
    const w = await seatedEvent({ seats: labels(4), unseated: true });
    const buyer = await registerUser();
    const res = await postOrder(buyer.token, w.event.id, { items: lines(w) });
    expectError(res, 400, 'validation_error');
    assert.ok(allAvailable(await seatStatus(w.event.id, w.seated.id)), `no seat held after ${brief(res)}`);
    const tt = await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id);
    assert.equal(tt.remaining, 4, `remaining unchanged after ${brief(res)}`);
  });
}

test('S-E2: a seat held by another order is 409 seat_unavailable', async () => {
  const w = await seatedEvent({ seats: labels(4) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(a.token, w.event.id, w.seated.id, ['A2']);
  const res = await orderSeats(b.token, w.event.id, w.seated.id, ['A2']);
  expectError(res, 409, 'seat_unavailable');
});

test('S-E3: a sold seat is 409 seat_unavailable, also asked in another case', async () => {
  const w = await seatedEvent({ seats: ['Row-1', 'Row-2'] });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  await buySeats(a.token, w.event.id, w.seated.id, ['Row-1']);
  const res = await orderSeats(b.token, w.event.id, w.seated.id, ['ROW-1']);
  expectError(res, 409, 'seat_unavailable');
});

test('S-E4: one unavailable seat among free ones: 409 and nothing is held', async () => {
  const w = await seatedEvent({ seats: labels(5) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(a.token, w.event.id, w.seated.id, ['A3']);
  const res = await orderSeats(b.token, w.event.id, w.seated.id, ['A1', 'A2', 'A3', 'A4']);
  expectError(res, 409, 'seat_unavailable');
  const map = await seatStatus(w.event.id, w.seated.id);
  assert.deepEqual(map, { A1: 'available', A2: 'available', A3: 'held', A4: 'available', A5: 'available' }, brief(res));
  const tt = await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id);
  assert.equal(tt.remaining, 4, `remaining after ${brief(res)}`);
});

test('S-E5: an unavailable seat in a mixed order: 409 seat_unavailable and the unseated line holds nothing', async () => {
  const w = await seatedEvent({ seats: labels(3), unseated: true });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(a.token, w.event.id, w.seated.id, ['A1']);
  const res = await orderSeats(b.token, w.event.id, w.seated.id, ['A1'], {
    extraLines: [{ ticket_type_id: w.general.id, quantity: 2 }],
  });
  expectError(res, 409, 'seat_unavailable');
  const general = await memberTicketType(w.owner.token, w.org.id, w.event.id, w.general.id);
  assert.equal(general.remaining, 10, `unseated stock unchanged after ${brief(res)}`);
});

test('S-E6: every seat taken: asking for one is seat_unavailable', async () => {
  const w = await seatedEvent({ seats: labels(2) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(a.token, w.event.id, w.seated.id, ['A1', 'A2']);
  expectError(await orderSeats(b.token, w.event.id, w.seated.id, ['A1']), 409, 'seat_unavailable');
});

test('S-E7: D1: a 400 comes before seat_unavailable (unknown label next to a held seat)', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(a.token, w.event.id, w.seated.id, ['A1']);
  expectError(await orderSeats(b.token, w.event.id, w.seated.id, ['A1', 'Q7']), 400, 'validation_error');
});

test('S-E8: a buyer cannot take a seat they already hold in another pending order', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const a = await registerUser();
  await holdSeats(a.token, w.event.id, w.seated.id, ['A1']);
  expectError(await orderSeats(a.token, w.event.id, w.seated.id, ['A1']), 409, 'seat_unavailable');
});

test('S-E9: a refused seat order does not use up its idempotency key', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  const hold = await holdSeats(a.token, w.event.id, w.seated.id, ['A1']);
  const key = `seat-${Date.now()}`;
  expectError(await orderSeats(b.token, w.event.id, w.seated.id, ['A1'], { key }), 409, 'seat_unavailable');
  const freed = await api('POST', `/api/orders/${hold.id}/cancel`, { token: a.token });
  assert.equal(freed.status, 200, brief(freed));
  const again = await orderSeats(b.token, w.event.id, w.seated.id, ['A1'], { key });
  assert.equal(again.status, 201, brief(again));
});
