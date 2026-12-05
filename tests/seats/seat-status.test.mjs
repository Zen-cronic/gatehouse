// Reserved seats: how a seat's status moves through an order's life (Addendum B, part 3).
// Expiry is in hold.expiry.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, brief } from '../helpers/api.mjs';
import { registerUser, payOrder } from '../helpers/fixtures.mjs';
import { seatedEvent, holdSeats, buySeats, orderSeats, seatStatus, memberTicketType, labels, GOOD_CARD } from '../helpers/seats.mjs';

const DECLINED = '4000000000000002';

test('S-S1: a seat in a pending order is held; the others stay available', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const buyer = await registerUser();
  await holdSeats(buyer.token, w.event.id, w.seated.id, ['A2']);
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'available', A2: 'held', A3: 'available' });
});

test('S-S2: paying turns held seats into sold', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const buyer = await registerUser();
  const order = await holdSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A3']);
  const paid = await payOrder(buyer.token, order.id, GOOD_CARD);
  assert.equal(paid.status, 200, brief(paid));
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'sold', A2: 'available', A3: 'sold' }, brief(paid));
});

test('S-S3: a declined payment leaves the seats held', async () => {
  const w = await seatedEvent({ seats: labels(2) });
  const buyer = await registerUser();
  const order = await holdSeats(buyer.token, w.event.id, w.seated.id, ['A1']);
  const res = await payOrder(buyer.token, order.id, DECLINED);
  assert.equal(res.status, 402, brief(res));
  assert.equal((await seatStatus(w.event.id, w.seated.id)).A1, 'held', brief(res));
});

test('S-S4: cancelling a pending order makes its seats available and buyable again', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  const order = await holdSeats(a.token, w.event.id, w.seated.id, ['A1', 'A2']);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, { token: a.token });
  assert.equal(c.status, 200, brief(c));
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'available', A2: 'available', A3: 'available' }, brief(c));
  const tt = await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id);
  assert.equal(tt.remaining, 3, brief(c));
  const again = await orderSeats(b.token, w.event.id, w.seated.id, ['a1']);
  assert.equal(again.status, 201, brief(again));
});

test('S-S5: a refund makes the refunded seat available again; the rest stay sold', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const buyer = await registerUser();
  const { order, tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A2']);
  const t2 = tickets.find((t) => t.seat === 'A2');
  assert.ok(t2, 'a ticket for A2');
  const r = await api('POST', `/api/orgs/${w.org.id}/orders/${order.id}/refunds`, {
    token: w.owner.token,
    body: { ticket_ids: [t2.id] },
    headers: { 'Idempotency-Key': randomUUID() },
  });
  assert.equal(r.status, 201, brief(r));
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'sold', A2: 'available', A3: 'available' }, brief(r));
  const tt = await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id);
  assert.equal(tt.remaining, 2, brief(r));
  const other = await registerUser();
  const { tickets: again } = await buySeats(other.token, w.event.id, w.seated.id, ['A2']);
  assert.deepEqual(again.map((t) => t.seat), ['A2'], 'the refunded seat was sold again');
});

test('S-S6: cancelling the event frees every seat (the map is then 404, so `remaining` shows it)', async () => {
  const w = await seatedEvent({ seats: labels(4) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  const paid = await buySeats(a.token, w.event.id, w.seated.id, ['A1', 'A2']);
  const pending = await holdSeats(b.token, w.event.id, w.seated.id, ['A3']);
  const c = await api('POST', `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token });
  assert.equal(c.status, 200, brief(c));
  const tt = await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id);
  assert.equal(tt.remaining, 4, `every seat available after ${brief(c)}`);
  const po = await api('GET', `/api/orders/${pending.id}`, { token: b.token });
  assert.equal(po.body?.order?.status, 'cancelled', brief(po));
  const pd = await api('GET', `/api/orders/${paid.order.id}`, { token: a.token });
  assert.equal(pd.status, 200, brief(pd));
  for (const t of pd.body.tickets) {
    assert.equal(t.status, 'void', brief(pd));
    assert.ok(['A1', 'A2'].includes(t.seat), `a void ticket keeps its seat label: ${brief(pd)}`);
  }
});
