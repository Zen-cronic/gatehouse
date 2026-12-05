// Regression: order detail returns ticket codes only to the buyer and to a
// current member of the event's org. The check is made by the statement
// that reads the tickets, so a member removed while the order is being read
// never receives codes issued after the removal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMember, createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, brief, expectError } from '../helpers/api.mjs';

test('a member sees an order with its tickets; once removed, the same request is 404', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const staff = await registerUser();
  const added = await addMember(w.owner.token, w.org.id, staff.email, 'staff');
  assert.equal(added.status, 201, brief(added));

  const order = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: 2 }]);
  assert.equal(order.status, 201, brief(order));
  const path = `/api/orders/${order.body.order.id}`;
  const pending = await api('GET', path, { token: staff.token });
  assert.equal(pending.status, 200, brief(pending));
  assert.equal(pending.body.tickets.length, 0);

  const paid = await payOrder(buyer.token, order.body.order.id);
  assert.equal(paid.status, 200, brief(paid));
  const seen = await api('GET', path, { token: staff.token });
  assert.equal(seen.status, 200, brief(seen));
  assert.equal(seen.body.order.status, 'paid');
  assert.equal(seen.body.tickets.length, 2);

  const removed = await api('DELETE', `/api/orgs/${w.org.id}/members/${staff.user.id}`, { token: w.owner.token });
  assert.equal(removed.status, 204, brief(removed));
  expectError(await api('GET', path, { token: staff.token }), 404, 'not_found');

  const mine = await api('GET', path, { token: buyer.token });
  assert.equal(mine.status, 200, brief(mine));
  assert.equal(mine.body.tickets.length, 2);
});

test('a read racing a removal and a payment never shows tickets to the removed member after the removal', async () => {
  // Many rounds of: the member reads in a loop while the owner removes them
  // and the buyer pays. Any 200 that carries tickets must have been sent
  // before the removal was answered.
  for (let round = 0; round < 8; round += 1) {
    const w = await setupPublishedEvent({ quantity: 5 });
    const buyer = await registerUser();
    const staff = await registerUser();
    const added = await addMember(w.owner.token, w.org.id, staff.email, 'staff');
    assert.equal(added.status, 201, brief(added));
    const order = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: 1 }]);
    assert.equal(order.status, 201, brief(order));
    const path = `/api/orders/${order.body.order.id}`;

    let removedAt = Infinity;
    let stop = false;
    const leaks = [];
    const reader = (async () => {
      while (!stop) {
        const sent = Date.now();
        const res = await api('GET', path, { token: staff.token });
        if (res.status === 200 && res.body.tickets.length > 0 && sent > removedAt) leaks.push(sent - removedAt);
        if (res.status !== 200 && res.status !== 404) leaks.push(brief(res));
      }
    })();
    const removal = api('DELETE', `/api/orgs/${w.org.id}/members/${staff.user.id}`, { token: w.owner.token }).then((res) => {
      removedAt = Date.now();
      return res;
    });
    const [removed, paid] = await Promise.all([removal, payOrder(buyer.token, order.body.order.id)]);
    assert.equal(removed.status, 204, brief(removed));
    assert.equal(paid.status, 200, brief(paid));
    stop = true;
    await reader;
    assert.deepEqual(leaks, []);
  }
});
