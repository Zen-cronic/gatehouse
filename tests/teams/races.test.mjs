// Concurrent team changes (Addendum A "Managing teams" and "Constraints", A18, A19).
// Each scenario runs 10 rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief } from '../helpers/api.mjs';
import { registerUser, addMember } from '../helpers/fixtures.mjs';
import {
  createTeam, patchTeam, addToTeam, mustAddToTeam, removeFromTeam, orgWithStaff, teamTree, levelOf,
  teamMemberIds,
} from './_teams.mjs';

const ROUNDS = 10;

async function newStaff(owner, org) {
  const person = await registerUser();
  const res = await addMember(owner.token, org.id, person.email, 'staff');
  assert.equal(res.status, 201, brief(res));
  return person;
}

function assertTreeValid(tree, where) {
  for (const id of tree.keys()) {
    const level = levelOf(tree, id);
    assert.ok(level !== Infinity, `${where}: team ${id} is in a parent cycle`);
    assert.ok(level <= 5, `${where}: team ${id} is at level ${level}`);
  }
}

test("A19: two leads removing a user's last two teams at once never leave the user in no team", async () => {
  const { owner, org, staff } = await orgWithStaff(2, 'Annex Choral Society');
  const [leadA, leadB] = staff;
  const teamA = await createTeam(owner.token, org.id, 'North');
  const teamB = await createTeam(owner.token, org.id, 'South');
  await mustAddToTeam(owner.token, org.id, teamA.id, leadA.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, teamB.id, leadB.user.id, 'lead');
  for (let round = 1; round <= ROUNDS; round += 1) {
    const person = await newStaff(owner, org);
    await mustAddToTeam(owner.token, org.id, teamA.id, person.user.id, 'member');
    await mustAddToTeam(owner.token, org.id, teamB.id, person.user.id, 'member');
    const results = await Promise.all([
      removeFromTeam(leadA.token, org.id, teamA.id, person.user.id),
      removeFromTeam(leadB.token, org.id, teamB.id, person.user.id),
    ]);
    for (const res of results) {
      assert.ok(res.status === 204 || res.status === 403, `round ${round}: ${brief(res)}`);
      if (res.status === 403) assert.equal(res.body?.error?.code, 'forbidden', `round ${round}: ${brief(res)}`);
    }
    const ok = results.filter((r) => r.status === 204).length;
    assert.ok(ok <= 1, `round ${round}: both removals succeeded (${results.map(brief).join('; ')})`);
    const inA = (await teamMemberIds(org.id, teamA.id, owner.token)).includes(person.user.id);
    const inB = (await teamMemberIds(org.id, teamB.id, owner.token)).includes(person.user.id);
    assert.ok(inA || inB, `round ${round}: the user was left in no team (${results.map(brief).join('; ')})`);
    assert.equal((inA ? 1 : 0) + (inB ? 1 : 0), 2 - ok, `round ${round}: memberships match the answers`);
  }
});

test('A19: two moves at once that would together make a cycle leave a valid tree', async () => {
  const { owner, org } = await orgWithStaff(0, 'Liberty Village Stage');
  const a = await createTeam(owner.token, org.id, 'East');
  const b = await createTeam(owner.token, org.id, 'West');
  for (let round = 1; round <= ROUNDS; round += 1) {
    const results = await Promise.all([
      patchTeam(owner.token, org.id, a.id, { parent_team_id: b.id }),
      patchTeam(owner.token, org.id, b.id, { parent_team_id: a.id }),
    ]);
    for (const res of results) {
      const fine = res.status === 200 || (res.status === 400 && res.body?.error?.code === 'team_cycle');
      assert.ok(fine, `round ${round}: ${brief(res)}`);
    }
    assert.ok(results.filter((r) => r.status === 200).length <= 1, `round ${round}: both moves succeeded`);
    assertTreeValid(await teamTree(org.id, owner.token), `round ${round}`);
    for (const t of [a, b]) {
      const reset = await patchTeam(owner.token, org.id, t.id, { parent_team_id: null });
      assert.equal(reset.status, 200, `round ${round} reset: ${brief(reset)}`);
    }
  }
});

test('A19: two moves at once that would together pass level 5 leave a valid tree', async () => {
  const { owner, org } = await orgWithStaff(0, 'Leslie Spit Players');
  // Three chains of two: P1 > P2, Q1 > Q2, R1 > R2.
  const p1 = await createTeam(owner.token, org.id, 'P1');
  const p2 = await createTeam(owner.token, org.id, 'P2', p1.id);
  const q1 = await createTeam(owner.token, org.id, 'Q1');
  const q2 = await createTeam(owner.token, org.id, 'Q2', q1.id);
  const r1 = await createTeam(owner.token, org.id, 'R1');
  await createTeam(owner.token, org.id, 'R2', r1.id);
  for (let round = 1; round <= ROUNDS; round += 1) {
    // Either move alone reaches level 4; both together put R2 on level 6.
    const results = await Promise.all([
      patchTeam(owner.token, org.id, q1.id, { parent_team_id: p2.id }),
      patchTeam(owner.token, org.id, r1.id, { parent_team_id: q2.id }),
    ]);
    for (const res of results) {
      const fine = res.status === 200 || (res.status === 400 && res.body?.error?.code === 'team_too_deep');
      assert.ok(fine, `round ${round}: ${brief(res)}`);
    }
    assert.equal(results.filter((r) => r.status === 200).length, 1, `round ${round}: ${results.map(brief).join('; ')}`);
    assertTreeValid(await teamTree(org.id, owner.token), `round ${round}`);
    for (const t of [q1, r1]) {
      const reset = await patchTeam(owner.token, org.id, t.id, { parent_team_id: null });
      assert.equal(reset.status, 200, `round ${round} reset: ${brief(reset)}`);
    }
  }
});

test('the same user added to the same team 10 times at once: one 201, the rest 409 already_member', async () => {
  const { owner, org } = await orgWithStaff(0, 'Trinity Bellwoods Band');
  const team = await createTeam(owner.token, org.id, 'Brass');
  for (let round = 1; round <= ROUNDS; round += 1) {
    const person = await newStaff(owner, org);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => addToTeam(owner.token, org.id, team.id, person.user.id, i % 2 ? 'lead' : 'member')),
    );
    const created = results.filter((r) => r.status === 201);
    assert.equal(created.length, 1, `round ${round}: ${results.map(brief).join('; ')}`);
    for (const res of results) {
      if (res.status !== 201) {
        assert.equal(res.status, 409, `round ${round}: ${brief(res)}`);
        assert.equal(res.body?.error?.code, 'already_member', `round ${round}: ${brief(res)}`);
      }
    }
    const ids = await teamMemberIds(org.id, team.id, owner.token);
    assert.equal(ids.filter((id) => id === person.user.id).length, 1, `round ${round}: listed once`);
  }
});
