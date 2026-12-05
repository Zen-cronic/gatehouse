// Regression: the org member routes (role change, removal) lock membership
// rows in the same order as the team routes: ascending user id. They used to
// lock the owners' rows first and the target's row last, whatever its id, so
// an owner changing or removing a member while that member was added to or
// removed from a team could wait on each other until the database broke the
// tie a second later.
//
// The member has a lower user id than the owner: that is the pairing where
// the two old orders crossed. Every round uses a new org of the same owner,
// so the same two users meet again as owner and staff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';
import { quietOrg, STALLED_ROUNDS_ALLOWED, timed, waitedOnDeadlock } from '../helpers/lock-waits.mjs';

// What counts as a wait on a deadlock, and why a round or two may be over
// the limit on a busy machine, is in tests/helpers/lock-waits.mjs. Before the
// fix 7 of 30 rounds were over it.
const ROUNDS = 30;

async function userWhere(wanted) {
  for (let batch = 0; batch < 8; batch += 1) {
    const people = await Promise.all([registerUser(), registerUser(), registerUser(), registerUser()]);
    const found = people.find((person) => wanted(person.user.id));
    if (found) return found;
  }
  throw new Error('no registered user had a suitable id');
}

test('an owner changing or removing a member while that member is added to or removed from a team: right answers, no 5xx, no wait on a deadlock, 30 rounds', async () => {
  const owner = await userWhere((id) => id >= '8');
  const member = await userWhere((id) => id < owner.user.id);
  const quiet = await quietOrg();
  const slowRounds = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    const org = await createOrg(owner.token);
    assert.equal((await addMember(owner.token, org.id, member.email, 'staff')).status, 201);
    const teams = `/api/orgs/${org.id}/teams`;
    const team = async (name) => {
      const res = await api('POST', teams, { token: owner.token, body: { name } });
      assert.equal(res.status, 201, brief(res));
      return res.body.team.id;
    };
    const [crew, stage] = [await team('Crew'), await team('Stage')];
    const joined = await api('POST', `${teams}/${crew}/members`, { token: owner.token, body: { user_id: member.user.id, role: 'member' } });
    assert.equal(joined.status, 201, brief(joined));

    const memberPath = `/api/orgs/${org.id}/members/${member.user.id}`;
    const removal = round % 2 === 1;
    const teamRemove = round % 4 >= 2;
    const [control, orgWrite, teamWrite] = await Promise.all([
      quiet.control(),
      timed(removal ? api('DELETE', memberPath, { token: owner.token }) : api('PATCH', memberPath, { token: owner.token, body: { role: 'owner' } })),
      timed(
        teamRemove
          ? api('DELETE', `${teams}/${crew}/members/${member.user.id}`, { token: owner.token })
          : api('POST', `${teams}/${stage}/members`, { token: owner.token, body: { user_id: member.user.id, role: 'member' } }),
      ),
    ]);
    const label = `round ${round} (${removal ? 'removal' : 'role change'} against team ${teamRemove ? 'remove' : 'add'})`;
    const both = `${brief(orgWrite.res)}; ${brief(teamWrite.res)}`;
    assert.ok(orgWrite.res.status < 500 && teamWrite.res.status < 500, `${label}: ${both}`);
    assert.equal(orgWrite.res.status, removal ? 204 : 200, `${label}: ${both}`);
    // The team write either came first, or found the member gone from the org (404).
    const teamDone = teamRemove ? 204 : 201;
    assert.ok(teamWrite.res.status === teamDone || (removal && teamWrite.res.status === 404), `${label}: ${both}`);
    if (waitedOnDeadlock(orgWrite, control) || waitedOnDeadlock(teamWrite, control)) {
      slowRounds.push(`${label}: ${orgWrite.ms} and ${teamWrite.ms} ms (control ${control.ms} ms)`);
    }

    // What is left agrees with the answers.
    const members = await api('GET', `/api/orgs/${org.id}/members?limit=100`, { token: owner.token });
    assert.equal(members.status, 200, brief(members));
    const left = members.body.items.find((item) => item.user.id === member.user.id);
    if (removal) assert.equal(left, undefined, `${label}: the member is gone from the org`);
    else assert.equal(left?.role, 'owner', `${label}: the member is an owner`);
    const inTeam = async (teamId) => {
      const res = await api('GET', `${teams}/${teamId}/members?limit=100`, { token: owner.token });
      assert.equal(res.status, 200, brief(res));
      return res.body.items.some((item) => item.user.id === member.user.id);
    };
    assert.equal(await inTeam(crew), !removal && !teamRemove, `${label}: the first team`);
    assert.equal(await inTeam(stage), !removal && !teamRemove, `${label}: the second team`);
  }
  assert.ok(
    slowRounds.length <= STALLED_ROUNDS_ALLOWED,
    `${slowRounds.length} of ${ROUNDS} rounds waited a second or more longer than the control: ${slowRounds.join('; ')}`,
  );
});
