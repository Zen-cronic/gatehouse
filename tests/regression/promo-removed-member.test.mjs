// Regression (review of the promo landing): a staff member whose team does
// not cover an event must get 404 on its promo codes at every moment,
// also at the moment an owner removes them from the org. Their team rows go
// with the membership, and a request that read the membership just before
// must not then be taken for staff in no team (who see every event).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';
import { createTeam, createTeamEvent, mustAddTeamMember } from '../helpers/teams.mjs';

const ROUNDS = 40;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('B7: removal from the org never opens another team\'s promo codes, not even for an instant', async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const music = await createTeam(owner.token, org.id, 'Music');
  const sports = await createTeam(owner.token, org.id, 'Sports');
  const made = await createTeamEvent(owner.token, org.id, sports.id, { title: 'Harbour Cup Final' });
  const eventId = made.event?.id ?? made.id;
  const promos = `/api/orgs/${org.id}/events/${eventId}/promo-codes`;
  const created = await api('POST', promos, {
    token: owner.token,
    body: { code: 'SPORTS-ONLY', discount_type: 'percent', discount_value: 10 },
  });
  assert.equal(created.status, 201);

  const seen = {};
  for (let round = 0; round < ROUNDS; round++) {
    const staff = await registerUser();
    assert.equal((await addMember(owner.token, org.id, staff.email, 'staff')).status, 201);
    await mustAddTeamMember(owner.token, org.id, music.id, staff.user.id);
    assert.equal((await api('GET', promos, { token: staff.token })).status, 404, 'hidden before the removal');
    const reads = Array.from({ length: 24 }, (_, i) => sleep(i * 0.4).then(() => api('GET', promos, { token: staff.token })));
    const [removed, ...answers] = await Promise.all([
      sleep(3).then(() => api('DELETE', `/api/orgs/${org.id}/members/${staff.user.id}`, { token: owner.token })),
      ...reads,
    ]);
    assert.ok(removed.status < 300, `removal answered ${removed.status}`);
    for (const r of answers) seen[r.status] = (seen[r.status] ?? 0) + 1;
  }
  assert.deepEqual(Object.keys(seen), ['404'], `every read is 404; got ${JSON.stringify(seen)}`);
});
