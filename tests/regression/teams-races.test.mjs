// Regression: races on team membership that could hand a staff member the
// whole org (Addendum A, A18 and A19). Each scenario runs 10 rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

const ROUNDS = 10;

async function staffOf(owner, org) {
  const person = await registerUser();
  const res = await addMember(owner.token, org.id, person.email, 'staff');
  assert.equal(res.status, 201, brief(res));
  return person;
}
async function team(owner, org, name, parent) {
  const res = await api('POST', `/api/orgs/${org.id}/teams`, { token: owner.token, body: { name, ...(parent ? { parent_team_id: parent } : {}) } });
  assert.equal(res.status, 201, brief(res));
  return res.body.team;
}
const add = (token, org, teamId, userId, role = 'member') =>
  api('POST', `/api/orgs/${org.id}/teams/${teamId}/members`, { token, body: { user_id: userId, role } });
const remove = (token, org, teamId, userId) => api('DELETE', `/api/orgs/${org.id}/teams/${teamId}/members/${userId}`, { token });
async function teamsOf(owner, org, teamIds, userId) {
  const held = [];
  for (const id of teamIds) {
    const res = await api('GET', `/api/orgs/${org.id}/teams/${id}/members?limit=100`, { token: owner.token });
    assert.equal(res.status, 200, brief(res));
    if (res.body.items.some((item) => item.user.id === userId)) held.push(id);
  }
  return held;
}

test('A18: a lead leaving their own last two teams at once keeps one of them', async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const north = await team(owner, org, 'North');
  const south = await team(owner, org, 'South');
  for (let round = 1; round <= ROUNDS; round += 1) {
    const lead = await staffOf(owner, org);
    for (const t of [north, south]) assert.equal((await add(owner.token, org, t.id, lead.user.id, 'lead')).status, 201);
    const results = await Promise.all([remove(lead.token, org, north.id, lead.user.id), remove(lead.token, org, south.id, lead.user.id)]);
    const statuses = results.map((res) => res.status).sort();
    assert.deepEqual(statuses, [204, 403], `round ${round}: ${results.map(brief).join('; ')}`);
    assert.equal((await teamsOf(owner, org, [north.id, south.id], lead.user.id)).length, 1, `round ${round}: one team is left`);
  }
});

test('A17, A18: a lead adding a user while an owner removes that user from their only team never gives them a first team', async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const root = await team(owner, org, 'Festival');
  const stage = await team(owner, org, 'Main Stage', root.id);
  const crew = await team(owner, org, 'Crew', root.id);
  const lead = await staffOf(owner, org);
  assert.equal((await add(owner.token, org, root.id, lead.user.id, 'lead')).status, 201);
  for (let round = 1; round <= ROUNDS; round += 1) {
    const person = await staffOf(owner, org);
    assert.equal((await add(owner.token, org, stage.id, person.user.id)).status, 201);
    const [added, removed] = await Promise.all([add(lead.token, org, crew.id, person.user.id), remove(owner.token, org, stage.id, person.user.id)]);
    assert.equal(removed.status, 204, `round ${round}: ${brief(removed)}`);
    assert.ok(added.status === 201 || added.status === 403, `round ${round}: ${brief(added)}`);
    const held = await teamsOf(owner, org, [stage.id, crew.id], person.user.id);
    // Either the add came first (the user keeps Crew), or the removal did
    // and the lead was refused (the user is in no team, by the owner's hand).
    assert.deepEqual(held, added.status === 201 ? [crew.id] : [], `round ${round}: memberships match the answers`);
  }
});

test('rule 1: adding a user to a team while they are removed from the org leaves no team membership behind', async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const crew = await team(owner, org, 'Crew');
  for (let round = 1; round <= ROUNDS; round += 1) {
    const person = await staffOf(owner, org);
    const [added, removed] = await Promise.all([
      add(owner.token, org, crew.id, person.user.id),
      api('DELETE', `/api/orgs/${org.id}/members/${person.user.id}`, { token: owner.token }),
    ]);
    assert.equal(removed.status, 204, `round ${round}: ${brief(removed)}`);
    assert.ok(added.status === 201 || added.status === 404, `round ${round}: ${brief(added)}`);
    assert.deepEqual(await teamsOf(owner, org, [crew.id], person.user.id), [], `round ${round}: a removed org member is in no team`);
  }
});
