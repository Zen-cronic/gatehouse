// Reserved seats: two findings of the review of the seats landing, each
// reproduced here before it was fixed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, brief, expectError } from '../helpers/api.mjs';
import { createTicketType, payOrder, publishEvent, registerUser } from '../helpers/fixtures.mjs';
import { cancelEvent } from '../helpers/refunds.mjs';
import { createSeatedType, draftEvent, GOOD_CARD, holdSeats, labels, orderSeats, postOrder, seatedEvent, seatStatus } from '../helpers/seats.mjs';

// H2: once an event is cancelled, only an exact repeat of the request that
// made an order there is answered (with its stored 201). Any other request,
// the same key with another body included, is a 404, whatever is wrong with
// that body.
test('a used key with a changed seat body on a cancelled event is 404, not a 400 about the seats', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1'], { key });
  assert.equal(first.status, 201, brief(first));
  assert.equal((await cancelEvent(w.owner.token, w.org.id, w.event.id)).status, 200);

  const replay = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1'], { key });
  assert.equal(replay.status, 201, `the exact repeat is still answered: ${brief(replay)}`);
  assert.equal(replay.body.order.id, first.body.order.id);

  const changed = [
    ['the same seat twice', { items: [{ ticket_type_id: w.seated.id, seats: ['A1', 'a1'] }] }],
    ['quantity and seats together', { items: [{ ticket_type_id: w.seated.id, seats: ['A1'], quantity: 1 }] }],
    ['neither quantity nor seats', { items: [{ ticket_type_id: w.seated.id }] }],
    ['one type by quantity and by seats', { items: [{ ticket_type_id: w.seated.id, seats: ['A1'] }, { ticket_type_id: w.seated.id, quantity: 1 }] }],
    ['another seat', { items: [{ ticket_type_id: w.seated.id, seats: ['A2'] }] }],
  ];
  for (const [label, body] of changed) {
    expectError(await postOrder(buyer.token, w.event.id, body, { key }), 404, 'not_found');
    assert.ok(label);
  }
});

// "If any requested seat isn't available, nothing is held and the response
// is 409 seat_unavailable": also when another line of the same order is sold
// out, and whichever ticket type has the lower id.
test('a sold-out line beside an unavailable seat: 409 seat_unavailable whatever the order of the ticket type ids', async () => {
  const base = await draftEvent();
  const seated = await createSeatedType(base.owner.token, base.org.id, base.event.id, labels(2));
  // Ticket type ids are random: make ordinary types until one sorts before the seated type and one after.
  let before = null;
  let after = null;
  for (let n = 0; n < 40 && !(before && after); n += 1) {
    const tt = await createTicketType(base.owner.token, base.org.id, base.event.id, { name: `General ${n}`, quantity: 1 });
    if (tt.id < seated.id) before ??= tt;
    else after ??= tt;
  }
  assert.ok(before && after, 'an ordinary ticket type on each side of the seated one');
  await publishEvent(base.owner.token, base.org.id, base.event.id);
  const [holder, buyer] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(holder.token, base.event.id, seated.id, ['A1']);
  for (const tt of [before, after]) {
    const sold = await postOrder(holder.token, base.event.id, { items: [{ ticket_type_id: tt.id, quantity: 1 }] });
    assert.equal(sold.status, 201, brief(sold));
    assert.equal((await payOrder(holder.token, sold.body.order.id, GOOD_CARD)).status, 200);
  }
  for (const tt of [before, after]) {
    const res = await postOrder(buyer.token, base.event.id, {
      items: [{ ticket_type_id: tt.id, quantity: 1 }, { ticket_type_id: seated.id, seats: ['A1', 'A2'] }],
    });
    expectError(res, 409, 'seat_unavailable');
  }
  assert.deepEqual(await seatStatus(base.event.id, seated.id), { A1: 'held', A2: 'available' }, 'nothing was held');
  // A sold-out line beside free seats is still sold_out.
  expectError(
    await postOrder(buyer.token, base.event.id, { items: [{ ticket_type_id: before.id, quantity: 1 }, { ticket_type_id: seated.id, seats: ['A2'] }] }),
    409,
    'sold_out',
  );
  assert.deepEqual(await seatStatus(base.event.id, seated.id), { A1: 'held', A2: 'available' });
});
