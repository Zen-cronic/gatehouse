// Regression: a hold stops counting the moment its order's expires_at has
// passed (D29), on the event routes too, without waiting for the sweeper.
// Runs only when ORDER_HOLD_SECONDS is 1 to 5 here and in the stack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { pendingOrder, shop } from '../helpers/orders.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = HOLD >= 1 && HOLD <= 5 ? false : 'set ORDER_HOLD_SECONDS to 1..5 to run expiry tests';

// Just past expires_at: well before a sweeper that runs a few times a second would act.
async function justAfter(order) {
  const wait = Date.parse(order.expires_at) - Date.now() + 40;
  if (wait > 0) await sleep(wait);
}

test('D29: the event detail stops counting a hold as soon as it lapses', { skip }, async () => {
  const w = await shop({ quantity: 2 });
  const order = await pendingOrder(w, w.buyer, 2);
  await justAfter(order);
  const [member, pub] = await Promise.all([
    api('GET', `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token }),
    api('GET', `/api/events/${w.event.id}`),
  ]);
  assert.equal(member.status, 200, brief(member));
  assert.equal(pub.status, 200, brief(pub));
  assert.equal(member.body.ticket_types[0].remaining, 2);
  assert.equal(pub.body.ticket_types[0].remaining, 2);
});

test('V6: quantity can be lowered as soon as a hold lapses', { skip }, async () => {
  const w = await shop({ quantity: 2 });
  const order = await pendingOrder(w, w.buyer, 2);
  await justAfter(order);
  const res = await api('PATCH', `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.ticketType.id}`, {
    token: w.owner.token, body: { quantity: 1 },
  });
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.ticket_type.quantity, 1);
  assert.equal(res.body.ticket_type.remaining, 1);
});

test('D29: a PATCH that leaves quantity alone shows remaining without the lapsed hold', { skip }, async () => {
  const w = await shop({ quantity: 3 });
  const order = await pendingOrder(w, w.buyer, 2);
  await justAfter(order);
  const res = await api('PATCH', `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.ticketType.id}`, {
    token: w.owner.token, body: { name: 'Renamed at expiry' },
  });
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.ticket_type.remaining, 3);
});

test('D34: a lapsed hold owed to the waitlist is not shown as available', { skip }, async () => {
  const w = await shop({ quantity: 1 });
  const order = await pendingOrder(w, w.buyer, 1);
  const waiting = await registerUser({ name: 'Ignatius Abernethy' });
  const joined = await api('POST', `/api/events/${w.event.id}/ticket-types/${w.ticketType.id}/waitlist`, { token: waiting.token });
  assert.equal(joined.status, 201, brief(joined));
  await justAfter(order);
  const pub = await api('GET', `/api/events/${w.event.id}`);
  assert.equal(pub.status, 200, brief(pub));
  assert.equal(pub.body.ticket_types[0].remaining, 0);
});
