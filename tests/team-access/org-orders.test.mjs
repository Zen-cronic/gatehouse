// Addendum A rule 8: the org order list holds only orders of events the caller can see.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { EVENT_KEYS, SEES, USER_KEYS, brief, keyOf, orgOrders, paid, pending, teamWorld } from '../helpers/team-money.mjs';

let w;
const keyOfOrder = new Map(); // order id -> event key, for every order of this org

// The fixture's paid order on each event, then two more rounds across the
// events (one paid, one pending), so orders of hidden events sit between the
// visible ones in creation order.
before(async () => {
  w = await teamWorld({ tickets: 1 });
  for (const key of EVENT_KEYS) keyOfOrder.set(w.events[key].order.id, key);
  for (const key of EVENT_KEYS) keyOfOrder.set((await paid(w, key, 1)).order.id, key);
  for (const key of EVENT_KEYS) keyOfOrder.set((await pending(w, key)).order.id, key);
});

const expectedFor = (who) => [...keyOfOrder].filter(([, key]) => SEES[who].includes(key)).map(([id]) => id).sort();

for (const who of USER_KEYS) {
  test(`rule 8: ${who} lists exactly the orders of ${SEES[who].join(', ')}`, async () => {
    const { items } = await orgOrders(w.users[who].token, w.org.id);
    assert.deepEqual(items.map((o) => o.id).sort(), expectedFor(who));
    for (const o of items) assert.ok(SEES[who].includes(keyOf(w, o.event_id)), `${who} sees no order of an event they cannot see`);
  });
}

test('rule 7: a member of Music lists no order of Toronto, Sports or Ottawa', async () => {
  const { items } = await orgOrders(w.users.memberMusic.token, w.org.id);
  const hidden = ['toronto', 'sports', 'ottawa'].map((k) => w.events[k].event.id);
  assert.ok(items.length > 0, 'the list is not empty');
  assert.ok(items.every((o) => !hidden.includes(o.event_id)), 'access never flows up or sideways');
});

test('rule 8 D7: limit=1 pages over the filtered set only, oldest first, each order once', async () => {
  const who = 'memberSports';
  const { items, pages } = await orgOrders(w.users[who].token, w.org.id, 1);
  assert.equal(items.length, expectedFor(who).length, 'one visible order per page');
  assert.equal(pages, items.length, 'no page is spent on hidden orders');
  assert.equal(new Set(items.map((o) => o.id)).size, items.length, 'no order repeats');
  const all = await orgOrders(w.owner.token, w.org.id);
  const mine = new Set(items.map((o) => o.id));
  assert.deepEqual(items.map((o) => o.id), all.items.filter((o) => mine.has(o.id)).map((o) => o.id), 'same order as the owner list');
});

test('rule 8 D7: limit=2 for the lead of Toronto returns full pages of visible orders', async () => {
  const who = 'leadToronto';
  const first = await api('GET', `/api/orgs/${w.org.id}/orders?limit=2`, { token: w.users[who].token });
  assert.equal(first.status, 200, brief(first));
  assert.equal(first.body.items.length, 2, 'a page is filled from the visible orders');
  assert.ok(first.body.next_cursor, 'more visible orders follow');
  const { items } = await orgOrders(w.users[who].token, w.org.id, 2);
  assert.deepEqual(items.map((o) => o.id).sort(), expectedFor(who));
});

test('cross-tenant: the owner of another org gets 404 on this org order list', async () => {
  expectError(await api('GET', `/api/orgs/${w.org.id}/orders`, { token: w.other.owner.token }), 404, 'not_found');
});

test('rule 9: the buyer, who is in no org, still gets 404 on the org order list', async () => {
  expectError(await api('GET', `/api/orgs/${w.org.id}/orders`, { token: w.buyer.token }), 404, 'not_found');
});
