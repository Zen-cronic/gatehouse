// Regression: a change to an event gets its turn while the door is busy.
// Check-in used to take a shared lock on the event row without first taking
// its place in the event's queue, so the shared locks of a busy door
// overlapped and an edit of the event waited for a gap, holding the queue
// (and so every order and payment of the event) while it did.
//
// Nothing here is measured by the clock, so the speed of the machine changes
// nothing. The check-ins are the yardstick: the test counts how many of them
// were answered while one PATCH was in flight. A PATCH that has its turn is
// passed by the check-ins already in flight (one per client at most) and by
// the few that are answered before it reaches the queue; the ones that come
// later wait behind it. A PATCH that waits for a gap is passed by many times
// more: about 10 per client before the fix, about 1 after it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { buyTickets, registerUser } from '../helpers/fixtures.mjs';
import { checkIn, setupDoor } from '../helpers/door.mjs';

const CLIENTS = 40;
const PATCHES = 15;
const PASSED_BY_LIMIT = 4 * CLIENTS;

test('40 clients checking in at one event: every PATCH of the event answers 200 and waits for no more than the check-ins in flight', async () => {
  const door = await setupDoor({ quantity: 40 });
  const buyer = await registerUser();
  const { tickets } = await buyTickets(buyer.token, door.event.id, door.ticketType.id, 10);
  const codes = tickets.map((ticket) => ticket.code);

  let stop = false;
  let checkIns = 0;
  const unexpected = [];
  const clients = Array.from({ length: CLIENTS }, async (_, n) => {
    const token = n % 2 === 0 ? door.owner.token : door.staff.token;
    for (let turn = n; !stop; turn += 1) {
      const res = await checkIn(token, door.org.id, door.event.id, codes[turn % codes.length]);
      checkIns += 1;
      const expected = res.status === 200 || (res.status === 409 && res.body?.error?.code === 'already_checked_in');
      if (!expected) unexpected.push(brief(res));
    }
  });

  const passedBy = [];
  const failed = [];
  try {
    await sleep(300);
    for (let n = 1; n <= PATCHES; n += 1) {
      const before = checkIns;
      const res = await api('PATCH', `/api/orgs/${door.org.id}/events/${door.event.id}`, {
        token: door.owner.token,
        body: { description: `Doors open, edit ${n}` },
      });
      passedBy.push(checkIns - before);
      if (res.status !== 200) failed.push(brief(res));
      await sleep(100);
    }
  } finally {
    stop = true;
    await Promise.all(clients);
  }

  const sorted = [...passedBy].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  assert.deepEqual(failed, [], 'every PATCH answered 200');
  assert.deepEqual(unexpected, [], 'every check-in answered 200 or 409 already_checked_in');
  assert.ok(checkIns > CLIENTS, `the door was not busy: ${checkIns} check-ins`);
  assert.ok(
    median <= PASSED_BY_LIMIT,
    `check-ins answered during one PATCH: median ${median}, each ${passedBy.join(', ')} (${CLIENTS} clients, limit ${PASSED_BY_LIMIT})`,
  );
});
