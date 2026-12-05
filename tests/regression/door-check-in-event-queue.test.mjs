// Regression: a change to an event gets its turn while the door is busy.
// Check-in used to take a shared lock on the event row without first taking
// its place in the event's queue, so the shared locks of a busy door
// overlapped and an edit of the event waited for a gap, holding the queue
// (and so every order and payment of the event) while it did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { buyTickets, registerUser } from '../helpers/fixtures.mjs';
import { checkIn, setupDoor } from '../helpers/door.mjs';

const CLIENTS = 40;
const RUN_MS = 4000;
const PATCH_EVERY_MS = 200;
const MEDIAN_LIMIT_MS = 150;
// On a busy machine every request is slow, the PATCH included. The check-ins
// sent at the same time are the yardstick: a PATCH that had its turn takes
// about as long as a few of them, one that starves takes many times longer
// (8 times before the fix). So the limit is 150 ms, or 4 check-ins if that is more.
const CHECK_INS_LIMIT = 4;

test('40 clients checking in at one event: every PATCH of the event answers 200 and takes no longer than a few check-ins', async () => {
  const door = await setupDoor({ quantity: 40 });
  const buyer = await registerUser();
  const { tickets } = await buyTickets(buyer.token, door.event.id, door.ticketType.id, 10);
  const codes = tickets.map((ticket) => ticket.code);

  let stop = false;
  let checkIns = 0;
  const checkInTook = [];
  const unexpected = [];
  const clients = Array.from({ length: CLIENTS }, async (_, n) => {
    const token = n % 2 === 0 ? door.owner.token : door.staff.token;
    for (let turn = n; !stop; turn += 1) {
      const started = performance.now();
      const res = await checkIn(token, door.org.id, door.event.id, codes[turn % codes.length]);
      checkInTook.push(performance.now() - started);
      checkIns += 1;
      const expected = res.status === 200 || (res.status === 409 && res.body?.error?.code === 'already_checked_in');
      if (!expected) unexpected.push(brief(res));
    }
  });

  await sleep(500);
  const took = [];
  const failed = [];
  const until = Date.now() + RUN_MS;
  for (let n = 1; Date.now() < until; n += 1) {
    const started = performance.now();
    const res = await api('PATCH', `/api/orgs/${door.org.id}/events/${door.event.id}`, {
      token: door.owner.token,
      body: { description: `Doors open, edit ${n}` },
    });
    took.push(Math.round(performance.now() - started));
    if (res.status !== 200) failed.push(brief(res));
    await sleep(PATCH_EVERY_MS);
  }
  stop = true;
  await Promise.all(clients);

  const sorted = [...took].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  assert.deepEqual(failed, [], 'every PATCH answered 200');
  assert.deepEqual(unexpected, [], 'every check-in answered 200 or 409 already_checked_in');
  assert.ok(took.length >= 5, `only ${took.length} PATCH requests were sent`);
  assert.ok(checkIns > CLIENTS, `the door was not busy: ${checkIns} check-ins`);
  const checkInMedian = Math.round([...checkInTook].sort((a, b) => a - b)[Math.floor(checkInTook.length / 2)]);
  const limit = Math.max(MEDIAN_LIMIT_MS, CHECK_INS_LIMIT * checkInMedian);
  assert.ok(
    median < limit,
    `PATCH median ${median} ms (limit ${limit} ms, check-in median ${checkInMedian} ms), max ${sorted[sorted.length - 1]} ms over ${took.length} requests, during ${checkIns} check-ins`,
  );
});
