// Team depth and cycles on create and on PATCH (Addendum A "Constraints", A4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import {
  MISSING_ID, createTeam, createTeamRaw, patchTeam, mustAddToTeam, assertTeam, teamTree, levelOf,
} from './_teams.mjs';

async function freshOrg(name = 'Queen West Ensemble') {
  const owner = await registerUser();
  const org = await createOrg(owner.token, { name });
  return { owner, org };
}

// A chain of `n` teams, root first.
async function chain(token, orgId, n, prefix) {
  const out = [];
  let parent;
  for (let i = 1; i <= n; i += 1) {
    const t = await createTeam(token, orgId, `${prefix} ${i}`, parent);
    out.push(t);
    parent = t.id;
  }
  return out;
}

test('five levels are allowed', async () => {
  const { owner, org } = await freshOrg();
  const levels = await chain(owner.token, org.id, 5, 'Level');
  assert.equal(levels.length, 5);
  const tree = await teamTree(org.id, owner.token);
  assert.equal(levelOf(tree, levels[4].id), 5, 'the fifth team is at level 5');
});

test('a sixth level is 400 team_too_deep, and nothing is created', async () => {
  const { owner, org } = await freshOrg();
  const levels = await chain(owner.token, org.id, 5, 'Level');
  expectError(await createTeamRaw(owner.token, org.id, { name: 'Level 6', parent_team_id: levels[4].id }), 400, 'team_too_deep');
  const tree = await teamTree(org.id, owner.token);
  assert.equal(tree.size, 5, 'no sixth team was stored');
});

test('a lead also gets 400 team_too_deep under a level-5 team in their subtree', async () => {
  const { owner, org } = await freshOrg();
  const levels = await chain(owner.token, org.id, 5, 'Level');
  const lead = await registerUser();
  const added = await addMember(owner.token, org.id, lead.email, 'staff');
  assert.equal(added.status, 201, brief(added));
  await mustAddToTeam(owner.token, org.id, levels[2].id, lead.user.id, 'lead');
  expectError(await createTeamRaw(lead.token, org.id, { name: 'Level 6', parent_team_id: levels[4].id }), 400, 'team_too_deep');
});

test('A4: moving a team so its deepest descendant reaches level 5 is allowed', async () => {
  const { owner, org } = await freshOrg();
  const target = await chain(owner.token, org.id, 2, 'Host');
  const moved = await chain(owner.token, org.id, 3, 'Branch');
  // Branch 1 goes under Host 2 (level 3), so Branch 3 lands on level 5.
  const res = await patchTeam(owner.token, org.id, moved[0].id, { parent_team_id: target[1].id });
  assert.equal(res.status, 200, brief(res));
  assertTeam(res, res.body.team, { parent_team_id: target[1].id });
  const tree = await teamTree(org.id, owner.token);
  assert.equal(levelOf(tree, moved[2].id), 5, 'the deepest descendant is at level 5');
});

test('A4: moving a team so its deepest descendant passes level 5 is 400 team_too_deep', async () => {
  const { owner, org } = await freshOrg();
  const target = await chain(owner.token, org.id, 3, 'Host');
  const moved = await chain(owner.token, org.id, 3, 'Branch');
  // Branch 1 alone would be level 4, but Branch 3 would be level 6.
  expectError(await patchTeam(owner.token, org.id, moved[0].id, { parent_team_id: target[2].id }), 400, 'team_too_deep');
  const tree = await teamTree(org.id, owner.token);
  assert.equal(tree.get(moved[0].id), null, 'the moved team is still a root');
});

test('A4: moving a leaf under a level-5 team is 400 team_too_deep', async () => {
  const { owner, org } = await freshOrg();
  const levels = await chain(owner.token, org.id, 5, 'Level');
  const leaf = await createTeam(owner.token, org.id, 'Loose Leaf');
  expectError(await patchTeam(owner.token, org.id, leaf.id, { parent_team_id: levels[4].id }), 400, 'team_too_deep');
});

test('setting a team as its own parent is 400 team_cycle', async () => {
  const { owner, org } = await freshOrg();
  const team = await createTeam(owner.token, org.id, 'Selfie');
  expectError(await patchTeam(owner.token, org.id, team.id, { parent_team_id: team.id }), 400, 'team_cycle');
});

test('setting a child as the parent is 400 team_cycle', async () => {
  const { owner, org } = await freshOrg();
  const [a, b] = await chain(owner.token, org.id, 2, 'Loop');
  expectError(await patchTeam(owner.token, org.id, a.id, { parent_team_id: b.id }), 400, 'team_cycle');
});

test('setting a deeper descendant as the parent is 400 team_cycle, and the tree is unchanged', async () => {
  const { owner, org } = await freshOrg();
  const levels = await chain(owner.token, org.id, 4, 'Loop');
  expectError(await patchTeam(owner.token, org.id, levels[1].id, { parent_team_id: levels[3].id }), 400, 'team_cycle');
  const tree = await teamTree(org.id, owner.token);
  assert.equal(tree.get(levels[1].id), levels[0].id, 'the parent did not change');
  assert.equal(levelOf(tree, levels[3].id), 4, 'the chain is intact');
});

test('A4: team_cycle is checked before depth', async () => {
  const { owner, org } = await freshOrg();
  const levels = await chain(owner.token, org.id, 5, 'Level');
  // Level 2 under level 5 is a cycle, and would also be too deep.
  expectError(await patchTeam(owner.token, org.id, levels[1].id, { parent_team_id: levels[4].id }), 400, 'team_cycle');
});

test('A4: parent_team_id null on PATCH makes the team a root', async () => {
  const { owner, org } = await freshOrg();
  const [a, b, c] = await chain(owner.token, org.id, 3, 'Uproot');
  const res = await patchTeam(owner.token, org.id, b.id, { parent_team_id: null });
  assert.equal(res.status, 200, brief(res));
  assertTeam(res, res.body.team, { name: 'Uproot 2', parent_team_id: null });
  assert.equal(res.body.team.id, b.id, brief(res));
  const tree = await teamTree(org.id, owner.token);
  assert.equal(tree.get(b.id), null, 'b is a root');
  assert.equal(tree.get(c.id), b.id, 'c moved with b');
  assert.equal(tree.get(a.id), null, 'a is still a root');
});

test('A4: a root can be moved under another team', async () => {
  const { owner, org } = await freshOrg();
  const host = await createTeam(owner.token, org.id, 'Host');
  const guest = await createTeam(owner.token, org.id, 'Guest');
  const res = await patchTeam(owner.token, org.id, guest.id, { parent_team_id: host.id });
  assert.equal(res.status, 200, brief(res));
  assertTeam(res, res.body.team, { name: 'Guest', parent_team_id: host.id });
});

test('A4: a PATCH with neither name nor parent_team_id is 400 validation_error', async () => {
  const { owner, org } = await freshOrg();
  const team = await createTeam(owner.token, org.id, 'Idle');
  expectError(await patchTeam(owner.token, org.id, team.id, {}), 400, 'validation_error');
});

test('moving under a team of another org is 404 not_found', async () => {
  const { owner, org } = await freshOrg();
  const team = await createTeam(owner.token, org.id, 'Homebody');
  const other = await freshOrg('Kensington Market Stage');
  const foreign = await createTeam(other.owner.token, other.org.id, 'Abroad');
  expectError(await patchTeam(owner.token, org.id, team.id, { parent_team_id: foreign.id }), 404, 'not_found');
});

test('moving under a team that does not exist is 404 not_found', async () => {
  const { owner, org } = await freshOrg();
  const team = await createTeam(owner.token, org.id, 'Wanderer');
  expectError(await patchTeam(owner.token, org.id, team.id, { parent_team_id: MISSING_ID }), 404, 'not_found');
});
