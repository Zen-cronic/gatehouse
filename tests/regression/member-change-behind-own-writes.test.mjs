// Regression: a change to a member gets its turn while that member keeps
// writing. Every write of an org member takes a shared lock on the member's
// membership row; adding the member to a team, removing them from one and
// changing their role lock that row exclusively. Shared locks that overlap
// leave no gap, so behind a staff member scanning tickets at a busy door the
// change waited for seconds (team add: 1.5 s at the median, 8 s at worst).
// Each write now takes its place in a line for the member's row first, and
// the line is served in arrival order.
//
// Nothing here is measured by the clock. The member's check-ins are the
// yardstick: a change that had its turn was passed by the check-ins already
// in flight and little more, however slow the machine is; one that starves
// is passed by thousands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { buyTickets, registerUser } from '../helpers/fixtures.mjs';
import { checkIn, setupDoor } from '../helpers/door.mjs';

const CLIENTS = 50;
const ROUNDS = 7;
// A request that had its turn is passed by about one check-in per client (the ones in flight).
// Ten per client leaves room for a machine that is busy with other work.
const LINE_LIMIT = 10 * CLIENTS;

function median(values) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

test('a staff member checking in at 50 clients: adding them to a team, removing them and changing their role wait for no more than the line', async () => {
  const door = await setupDoor({ quantity: 20 });
  const buyer = await registerUser();
  const { tickets } = await buyTickets(buyer.token, door.event.id, door.ticketType.id, 5);
  const codes = tickets.map((ticket) => ticket.code);
  const owner = door.owner.token;
  const member = door.staff;
  const teams = `/api/orgs/${door.org.id}/teams`;
  const made = await api('POST', teams, { token: owner, body: { name: 'Door Crew' } });
  assert.equal(made.status, 201, brief(made));
  const team = made.body.team.id;

  let stop = false;
  let answered = 0;
  const unexpected = [];
  const clients = Array.from({ length: CLIENTS }, async (_, n) => {
    for (let turn = n; !stop; turn += 1) {
      const res = await checkIn(member.token, door.org.id, door.event.id, codes[turn % codes.length]);
      answered += 1;
      const expected = res.status === 200 || (res.status === 409 && res.body?.error?.code === 'already_checked_in');
      if (!expected) unexpected.push(brief(res));
    }
  });

  const passedBy = { add: [], remove: [], 'role change': [] };
  let role = 'staff';
  async function change(kind, want, request) {
    const before = answered;
    const res = await request;
    assert.equal(res.status, want, `${kind}: ${brief(res)}`);
    passedBy[kind].push(answered - before);
  }
  try {
    await sleep(300);
    for (let round = 0; round < ROUNDS; round += 1) {
      await change('add', 201, api('POST', `${teams}/${team}/members`, { token: owner, body: { user_id: member.user.id, role: 'member' } }));
      await change('remove', 204, api('DELETE', `${teams}/${team}/members/${member.user.id}`, { token: owner }));
      // A real change each time: staff to owner, then back, and so on.
      role = role === 'staff' ? 'owner' : 'staff';
      await change('role change', 200, api('PATCH', `/api/orgs/${door.org.id}/members/${member.user.id}`, { token: owner, body: { role } }));
    }
  } finally {
    stop = true;
    await Promise.all(clients);
  }

  assert.deepEqual(unexpected, [], 'every check-in answered 200 or 409 already_checked_in');
  const members = await api('GET', `/api/orgs/${door.org.id}/members?limit=100`, { token: owner });
  assert.equal(members.status, 200, brief(members));
  assert.equal(members.body.items.find((item) => item.user.id === member.user.id)?.role, role, 'the last role change is the role the member has');
  assert.ok(answered > CLIENTS, `the door was not busy: ${answered} check-ins`);
  for (const [kind, counts] of Object.entries(passedBy)) {
    assert.ok(
      median(counts) <= LINE_LIMIT,
      `check-ins answered during one ${kind}: median ${median(counts)}, each ${counts.join(', ')} (${CLIENTS} clients)`,
    );
  }
});
