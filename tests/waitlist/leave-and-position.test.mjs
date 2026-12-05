// Waitlist: reading your position, leaving, and everyone behind moving up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { joinWaitlist, leaveWaitlist, waitlistMe, soldOutSetup } from '../helpers/refunds.mjs';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

async function queueOf(n) {
  const t = await soldOutSetup({ quantity: 1 });
  const people = [];
  for (let i = 0; i < n; i++) {
    const u = await registerUser();
    const res = await joinWaitlist(u.token, t.event.id, t.ticketType.id);
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.position, i + 1);
    people.push(u);
  }
  return { t, people };
}

const position = async (t, u) => {
  const res = await waitlistMe(u.token, t.event.id, t.ticketType.id);
  return res.status === 200 ? res.body.position : res.status;
};

test('R-WL1: GET waitlist/me returns 200 {position}', async () => {
  const { t, people } = await queueOf(2);
  const res = await waitlistMe(people[1].token, t.event.id, t.ticketType.id);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body, { position: 2 });
});

test('R-WL2: GET waitlist/me for someone not on the list returns 404', async () => {
  const { t } = await queueOf(1);
  const u = await registerUser();
  expectError(await waitlistMe(u.token, t.event.id, t.ticketType.id), 404, 'not_found');
});

test('R-WL3: leaving returns 204 with no body, and the user is off the list', async () => {
  const { t, people } = await queueOf(1);
  const res = await leaveWaitlist(people[0].token, t.event.id, t.ticketType.id);
  assert.equal(res.status, 204, res.text);
  assert.equal(res.text, '', 'D6: a 204 has no body');
  expectError(await waitlistMe(people[0].token, t.event.id, t.ticketType.id), 404, 'not_found');
});

test('R-WL4: when someone leaves, everyone behind them moves up', async () => {
  const { t, people } = await queueOf(4);
  assert.equal((await leaveWaitlist(people[1].token, t.event.id, t.ticketType.id)).status, 204);
  assert.deepEqual(
    await Promise.all(people.map((u) => position(t, u))),
    [1, 404, 2, 3],
  );
  assert.equal((await leaveWaitlist(people[0].token, t.event.id, t.ticketType.id)).status, 204);
  assert.deepEqual(
    await Promise.all(people.map((u) => position(t, u))),
    [404, 404, 1, 2],
  );
});

test('R-WL5: someone who joins after a leave goes to the back', async () => {
  const { t, people } = await queueOf(2);
  assert.equal((await leaveWaitlist(people[0].token, t.event.id, t.ticketType.id)).status, 204);
  const late = await registerUser();
  const res = await joinWaitlist(late.token, t.event.id, t.ticketType.id);
  assert.equal(res.status, 201, res.text);
  assert.deepEqual(res.body, { position: 2 });
});

test('R-WL6: rejoining after leaving is allowed and goes to the back', async () => {
  const { t, people } = await queueOf(3);
  assert.equal((await leaveWaitlist(people[0].token, t.event.id, t.ticketType.id)).status, 204);
  const res = await joinWaitlist(people[0].token, t.event.id, t.ticketType.id);
  assert.equal(res.status, 201, res.text);
  assert.deepEqual(res.body, { position: 3 });
});

test('R-WL7: leaving without being on the list returns 404', async () => {
  const { t } = await queueOf(1);
  const u = await registerUser();
  expectError(await leaveWaitlist(u.token, t.event.id, t.ticketType.id), 404, 'not_found');
});

test('R-WL8: leaving twice returns 404 the second time', async () => {
  const { t, people } = await queueOf(1);
  assert.equal((await leaveWaitlist(people[0].token, t.event.id, t.ticketType.id)).status, 204);
  expectError(await leaveWaitlist(people[0].token, t.event.id, t.ticketType.id), 404, 'not_found');
});

test('R-WL9: no token returns 401 on leave and on position', async () => {
  const { t } = await queueOf(1);
  expectError(await leaveWaitlist(undefined, t.event.id, t.ticketType.id), 401, 'unauthenticated');
  expectError(await waitlistMe(undefined, t.event.id, t.ticketType.id), 401, 'unauthenticated');
});

test('R-WL10: an unknown event or ticket type returns 404 on leave and on position', async () => {
  const { t, people } = await queueOf(1);
  const u = people[0];
  expectError(await leaveWaitlist(u.token, UNKNOWN, t.ticketType.id), 404, 'not_found');
  expectError(await leaveWaitlist(u.token, t.event.id, UNKNOWN), 404, 'not_found');
  expectError(await waitlistMe(u.token, UNKNOWN, t.ticketType.id), 404, 'not_found');
  expectError(await waitlistMe(u.token, t.event.id, UNKNOWN), 404, 'not_found');
  assert.equal(await position(t, u), 1, 'the failed calls changed nothing');
});

test('R-WL11: one user\'s place is per ticket type; another user cannot remove it', async () => {
  const { t, people } = await queueOf(2);
  const other = await soldOutSetup({ quantity: 1 });
  expectError(await leaveWaitlist(people[0].token, other.event.id, other.ticketType.id), 404, 'not_found');
  assert.equal(await position(t, people[0]), 1);
  assert.equal(await position(t, people[1]), 2);
});

test('R-WL12: positions are first come, first served under parallel joins', async () => {
  const t = await soldOutSetup({ quantity: 1 });
  const users = await Promise.all(Array.from({ length: 8 }, () => registerUser()));
  const res = await Promise.all(users.map((u) => joinWaitlist(u.token, t.event.id, t.ticketType.id)));
  for (const r of res) assert.equal(r.status, 201, r.text);
  assert.deepEqual(res.map((r) => r.body.position).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  const now = await Promise.all(users.map((u) => position(t, u)));
  assert.deepEqual(now, res.map((r) => r.body.position), 'GET agrees with what POST returned');
});
