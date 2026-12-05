// Regression: units added by raising quantity go to the waitlist first (D34).
// A waiting buyer gets the new unit; an order placed at the same moment by
// someone else does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { paidOrder, postOrder, shop } from '../helpers/orders.mjs';

const waitlistPath = (w) => `/api/events/${w.event.id}/ticket-types/${w.ticketType.id}/waitlist`;

test('D34: a quantity increase serves the waitlist before a concurrent order', async () => {
  const w = await shop({ quantity: 1 });
  await paidOrder(w);
  const waiting = await registerUser({ name: 'Rosamund Achterberg' });
  const joined = await api('POST', waitlistPath(w), { token: waiting.token });
  assert.equal(joined.status, 201, brief(joined));
  const rival = await registerUser({ name: 'Thaddeus Mbatha' });
  const [raised, rivalOrder] = await Promise.all([
    api('PATCH', `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.ticketType.id}`, {
      token: w.owner.token, body: { quantity: 2 },
    }),
    postOrder(rival.token, w.event.id, { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] }),
  ]);
  assert.equal(raised.status, 200, brief(raised));
  assert.equal(raised.body.ticket_type.remaining, 0);
  expectError(rivalOrder, 409, 'sold_out');
  const mine = await api('GET', '/api/me/orders', { token: waiting.token });
  assert.equal(mine.status, 200, brief(mine));
  assert.equal(mine.body.items.length, 1);
  assert.equal(mine.body.items[0].status, 'pending');
  expectError(await api('GET', `${waitlistPath(w)}/me`, { token: waiting.token }), 404, 'not_found');
});
