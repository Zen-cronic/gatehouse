// Regression: team writes take the org's tree lock first and then membership
// rows in ascending user id. Adding or removing a team member used to lock
// the target's row before the tree lock and the caller's row, so two requests
// could wait on each other; the database broke the tie after about a second
// and the answer, though right, came a second late.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';
import { quietOrg, STALLED_ROUNDS_ALLOWED, timed, waitedOnDeadlock } from '../helpers/lock-waits.mjs';

// What counts as a wait on a deadlock, and why a round or two may be over
// the limit on a busy machine, is in tests/helpers/lock-waits.mjs. Before the
// fix about half of the rounds were over it.
const ROUNDS = 15;

async function staffOf(owner, org) {
  const person = await registerUser();
  const res = await addMember(owner.token, org.id, person.email, 'staff');
  assert.equal(res.status, 201, brief(res));
  return person;
}
const createTeam = (token, org, name, parent) =>
  api('POST', `/api/orgs/${org.id}/teams`, { token, body: { name, ...(parent ? { parent_team_id: parent } : {}) } });
const add = (token, org, teamId, userId, role = 'member') =>
  api('POST', `/api/orgs/${org.id}/teams/${teamId}/members`, { token, body: { user_id: userId, role } });

async function festival() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const root = await createTeam(owner.token, org, 'Festival');
  assert.equal(root.status, 201, brief(root));
  return { owner, org, root: root.body.team };
}

async function memberIds(owner, org, teamId) {
  const res = await api('GET', `/api/orgs/${org.id}/teams/${teamId}/members?limit=100`, { token: owner.token });
  assert.equal(res.status, 200, brief(res));
  return res.body.items.map((item) => item.user.id).sort();
}

test('two leads adding each other to a team at the same moment: both 201 and no wait on a deadlock, 15 rounds', async () => {
  const { owner, org, root } = await festival();
  const [first, second] = [await staffOf(owner, org), await staffOf(owner, org)];
  for (const lead of [first, second]) {
    assert.equal((await add(owner.token, org, root.id, lead.user.id, 'lead')).status, 201);
  }
  const quiet = await quietOrg();
  const slow = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const stage = await createTeam(owner.token, org, `Stage ${round}`, root.id);
    assert.equal(stage.status, 201, brief(stage));
    const [control, ...answers] = await Promise.all([
      quiet.control(),
      timed(add(first.token, org, stage.body.team.id, second.user.id)),
      timed(add(second.token, org, stage.body.team.id, first.user.id)),
    ]);
    for (const { res } of answers) assert.equal(res.status, 201, `round ${round}: ${brief(res)}`);
    if (answers.some((answer) => waitedOnDeadlock(answer, control))) {
      slow.push(`round ${round}: ${answers.map((answer) => answer.ms).join(' and ')} ms (control ${control.ms} ms)`);
    }
    assert.deepEqual(await memberIds(owner, org, stage.body.team.id), [first.user.id, second.user.id].sort(), `round ${round}`);
  }
  assert.ok(slow.length <= STALLED_ROUNDS_ALLOWED, `${slow.length} of ${ROUNDS} rounds waited a second or more longer than the control: ${slow.join('; ')}`);
});

test('an owner adding a lead to a team while that lead creates a child team: both 201 and no wait on a deadlock, 15 rounds', async () => {
  const { owner, org, root } = await festival();
  const lead = await staffOf(owner, org);
  assert.equal((await add(owner.token, org, root.id, lead.user.id, 'lead')).status, 201);
  const quiet = await quietOrg();
  const slow = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const crew = await createTeam(owner.token, org, `Crew ${round}`, root.id);
    assert.equal(crew.status, 201, brief(crew));
    const [control, added, child] = await Promise.all([
      quiet.control(),
      timed(add(owner.token, org, crew.body.team.id, lead.user.id)),
      timed(createTeam(lead.token, org, `Shift ${round}`, root.id)),
    ]);
    assert.equal(added.res.status, 201, `round ${round}: ${brief(added.res)}`);
    assert.equal(child.res.status, 201, `round ${round}: ${brief(child.res)}`);
    assert.equal(child.res.body.team.parent_team_id, root.id, `round ${round}`);
    if (waitedOnDeadlock(added, control) || waitedOnDeadlock(child, control)) {
      slow.push(`round ${round}: ${added.ms} and ${child.ms} ms (control ${control.ms} ms)`);
    }
    assert.deepEqual(await memberIds(owner, org, crew.body.team.id), [lead.user.id], `round ${round}`);
  }
  assert.ok(slow.length <= STALLED_ROUNDS_ALLOWED, `${slow.length} of ${ROUNDS} rounds waited a second or more longer than the control: ${slow.join('; ')}`);
});
