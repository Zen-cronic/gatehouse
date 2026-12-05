// Regression: an owner handoff under a race never answers 409 last_owner
// while another owner exists. Owners A and B (A's user id sorts first) and a
// staff member C. At almost the same moment B makes C an owner, B steps down
// and A steps down. The last-owner rule used to count the owners from a
// snapshot taken before the request waited for the others, so A could be
// refused as the last owner although C had just become one.
//
// Whatever order the three run in, only these outcomes are possible:
//   C promoted, B stepped down, A stepped down     owners left: C
//   C promoted, B refused (last owner), A stepped down   owners left: B, C
//     (A stepped down first, then B was the last owner until C was promoted)
//   promotion refused (B was no longer an owner), B stepped down, A refused   owners left: A
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

const ROUNDS = 40;

const outcome = (res) => (res.status === 409 ? `409 ${res.body?.error?.code}` : String(res.status));

test('B promotes C, B steps down and A steps down at once: no step-down is refused as the last owner while another owner exists, 40 rounds', async () => {
  const [first, second, c] = await Promise.all([registerUser(), registerUser(), registerUser()]);
  const [a, b] = first.user.id < second.user.id ? [first, second] : [second, first];
  const seen = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const org = await createOrg(a.token);
    assert.equal((await addMember(a.token, org.id, b.email, 'owner')).status, 201);
    assert.equal((await addMember(a.token, org.id, c.email, 'staff')).status, 201);
    const member = (user) => `/api/orgs/${org.id}/members/${user.user.id}`;
    // The promotion goes first by a hair in two rounds of three, so the step-downs often wait behind it.
    const gap = round % 3;
    const [promotion, bDown, aDown] = await Promise.all([
      api('PATCH', member(c), { token: b.token, body: { role: 'owner' } }),
      sleep(gap).then(() => api('PATCH', member(b), { token: b.token, body: { role: 'staff' } })),
      sleep(2 * gap).then(() => api('PATCH', member(a), { token: a.token, body: { role: 'staff' } })),
    ]);
    const got = [outcome(promotion), outcome(bDown), outcome(aDown)].join(', ');
    seen[got] = (seen[got] ?? 0) + 1;
    const ownersLeft = {
      '200, 200, 200': [c],
      '200, 409 last_owner, 200': [b, c],
      '403, 200, 409 last_owner': [a],
    }[got];
    const all = `round ${round}: ${brief(promotion)}; ${brief(bDown)}; ${brief(aDown)}`;
    assert.ok(ownersLeft, `an outcome no order of the three requests explains (${got}): ${all}`);

    const reader = ownersLeft[0];
    const members = await api('GET', `/api/orgs/${org.id}/members?limit=100`, { token: reader.token });
    assert.equal(members.status, 200, brief(members));
    const owners = members.body.items.filter((item) => item.role === 'owner').map((item) => item.user.id).sort();
    assert.deepEqual(owners, ownersLeft.map((user) => user.user.id).sort(), `${all}: the owners left agree with the answers (${got})`);
  }
  assert.ok(Object.values(seen).reduce((sum, n) => sum + n, 0) === ROUNDS, JSON.stringify(seen));
});
