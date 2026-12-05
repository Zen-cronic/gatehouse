// Regression: with three owners, two of them removing each other at the same
// instant cannot both succeed. In any order, the second request comes from
// someone who is no longer a member (D43).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

async function threeOwners() {
  const [a, b, c] = await Promise.all([registerUser(), registerUser(), registerUser()]);
  const org = await createOrg(a.token);
  assert.equal((await addMember(a.token, org.id, b.email, 'owner')).status, 201);
  assert.equal((await addMember(a.token, org.id, c.email, 'owner')).status, 201);
  return { a, b, c, org };
}

test('D43: three owners, two remove each other at once: exactly one 204 and one 404, 20 rounds', async () => {
  for (let round = 0; round < 20; round += 1) {
    const { a, b, c, org } = await threeOwners();
    const [first, second] = await Promise.all([
      api('DELETE', `/api/orgs/${org.id}/members/${b.user.id}`, { token: a.token }),
      api('DELETE', `/api/orgs/${org.id}/members/${a.user.id}`, { token: b.token }),
    ]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [204, 404], `round ${round}: got ${statuses}`);
    const members = await api('GET', `/api/orgs/${org.id}/members`, { token: c.token });
    assert.equal(members.status, 200);
    assert.equal(members.body.items.length, 2, `round ${round}: one of the two is still a member`);
  }
});

test('D43: three owners, two demote each other at once: exactly one 200 and one 403, 10 rounds', async () => {
  for (let round = 0; round < 10; round += 1) {
    const { a, b, c, org } = await threeOwners();
    const [first, second] = await Promise.all([
      api('PATCH', `/api/orgs/${org.id}/members/${b.user.id}`, { token: a.token, body: { role: 'staff' } }),
      api('PATCH', `/api/orgs/${org.id}/members/${a.user.id}`, { token: b.token, body: { role: 'staff' } }),
    ]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [200, 403], `round ${round}: got ${statuses}`);
    const members = await api('GET', `/api/orgs/${org.id}/members`, { token: c.token });
    assert.equal(members.body.items.filter((m) => m.role === 'owner').length, 2, `round ${round}`);
  }
});

test('D43: an owner removed at the same instant cannot add a member, 10 rounds', async () => {
  for (let round = 0; round < 10; round += 1) {
    const { a, b, c, org } = await threeOwners();
    const outsider = await registerUser();
    const [removal, addition] = await Promise.all([
      api('DELETE', `/api/orgs/${org.id}/members/${b.user.id}`, { token: a.token }),
      addMember(b.token, org.id, outsider.email, 'owner'),
    ]);
    assert.equal(removal.status, 204);
    // Either the addition came first (201), or it came from a removed member (404).
    assert.ok([201, 404].includes(addition.status), `round ${round}: got ${addition.status}`);
    const visible = (await api('GET', `/api/orgs/${org.id}`, { token: outsider.token })).status === 200;
    assert.equal(visible, addition.status === 201, `round ${round}: the response and the membership disagree`);
    assert.equal((await api('GET', `/api/orgs/${org.id}`, { token: c.token })).status, 200);
  }
});
