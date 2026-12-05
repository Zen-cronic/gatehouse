// Unit tests for the team rules (Addendum A): what a caller may see and what
// a caller leads, given the teams under the ones they belong to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAccess, canSee, coveredEventsSql, isLeadAnywhere, leads, ledEventsSql, mayHandleMoney } from '../../src/shared/access-rules.ts';

// Toronto > Music > Jazz, Toronto > Sports, and a separate root, Ottawa.
const TORONTO = 'team-toronto';
const MUSIC = 'team-music';
const JAZZ = 'team-jazz';
const SPORTS = 'team-sports';
const OTTAWA = 'team-ottawa';
const ORG = 'org-1';
const USER = 'user-1';

// What the subtree walk returns for a member of Music (not a lead).
const musicMember = buildAccess(ORG, USER, 'staff', [{ id: MUSIC, led: false }, { id: JAZZ, led: false }]);
// A lead of Music who is also a plain member of Ottawa.
const musicLead = buildAccess(ORG, USER, 'staff', [{ id: MUSIC, led: true }, { id: JAZZ, led: true }, { id: OTTAWA, led: false }]);
const staffNoTeam = buildAccess(ORG, USER, 'staff', []);
// The walk is not even run for an owner; whatever it held would be ignored.
const owner = buildAccess(ORG, USER, 'owner', [{ id: MUSIC, led: true }]);

test('rule 2: an owner sees everything, whatever teams they are in', () => {
  assert.equal(owner.unrestricted, true);
  for (const team of [null, TORONTO, MUSIC, SPORTS, OTTAWA]) assert.equal(canSee(owner, team), true);
});

test('rule 3: staff in no team see every event of the org', () => {
  assert.equal(staffNoTeam.unrestricted, true);
  for (const team of [null, TORONTO, MUSIC, SPORTS]) assert.equal(canSee(staffNoTeam, team), true);
});

test('rules 4 and 7: staff in a team see events with no team and events in their subtree, never up or sideways', () => {
  assert.equal(musicMember.unrestricted, false);
  assert.equal(canSee(musicMember, null), true);
  assert.equal(canSee(musicMember, MUSIC), true);
  assert.equal(canSee(musicMember, JAZZ), true);
  assert.equal(canSee(musicMember, TORONTO), false, 'the parent team');
  assert.equal(canSee(musicMember, SPORTS), false, 'a sibling team');
  assert.equal(canSee(musicMember, OTTAWA), false, 'another root');
});

test('leads: only inside the subtree of a team where the caller is lead, and never an event with no team', () => {
  assert.equal(leads(musicLead, MUSIC), true);
  assert.equal(leads(musicLead, JAZZ), true);
  assert.equal(leads(musicLead, OTTAWA), false, 'a member there, not a lead');
  assert.equal(leads(musicLead, TORONTO), false);
  assert.equal(leads(musicLead, null), false, 'nobody leads an event with no team');
  assert.equal(leads(musicMember, MUSIC), false);
  assert.equal(leads(staffNoTeam, MUSIC), false);
  assert.equal(canSee(musicLead, OTTAWA), true, 'covered through plain membership');
});

test('leads is false for an owner; mayHandleMoney is what includes the owner', () => {
  assert.equal(leads(owner, MUSIC), false);
  assert.equal(isLeadAnywhere(owner), false);
  assert.equal(mayHandleMoney(owner, MUSIC), true);
  assert.equal(mayHandleMoney(owner, null), true);
  assert.equal(mayHandleMoney(musicLead, JAZZ), true);
  assert.equal(mayHandleMoney(musicLead, OTTAWA), false);
  assert.equal(mayHandleMoney(musicLead, null), false);
  assert.equal(mayHandleMoney(musicMember, MUSIC), false);
  assert.equal(mayHandleMoney(staffNoTeam, null), false);
});

test('isLeadAnywhere', () => {
  assert.equal(isLeadAnywhere(musicLead), true);
  assert.equal(isLeadAnywhere(musicMember), false);
  assert.equal(isLeadAnywhere(staffNoTeam), false);
});

test('a team reached twice, once as lead and once as member, counts as led', () => {
  const both = buildAccess(ORG, USER, 'staff', [{ id: JAZZ, led: false }, { id: JAZZ, led: true }]);
  assert.equal(leads(both, JAZZ), true);
  assert.equal(both.covered.size, 1);
});

test('the list conditions take the org and the caller, not the ids held in memory', () => {
  for (const access of [owner, staffNoTeam, musicMember, musicLead]) {
    for (const build of [coveredEventsSql, ledEventsSql]) {
      const cond = build(access, 'e.team_id', 3);
      assert.deepEqual(cond.params, [ORG, USER], 'always the same two parameters');
      assert.ok(cond.sql.includes('$3::uuid') && cond.sql.includes('$4::uuid'));
      assert.ok(!cond.sql.includes('$5'));
      assert.ok(!cond.sql.includes(MUSIC), 'no team id from memory is written into the statement');
      assert.ok(cond.sql.trimStart().startsWith('(') && cond.sql.trimEnd().endsWith(')'));
    }
  }
});

test('the led condition has no always-true form outside the owner check in the statement', () => {
  const cond = ledEventsSql(staffNoTeam, 'team_id', 1);
  assert.ok(!/\bTRUE\b/i.test(cond.sql));
  assert.ok(cond.sql.includes("m.role = 'owner'"));
  assert.ok(cond.sql.includes("tm.role = 'lead'"));
  assert.ok(!cond.sql.includes('IS NULL'), 'an event with no team is never led');
  // The same text whatever the caller: only the parameters differ.
  assert.equal(ledEventsSql(owner, 'team_id', 1).sql, cond.sql);
});

test('the column name is checked, so request text can never be put there by mistake', () => {
  assert.throws(() => coveredEventsSql(musicMember, 'team_id; DROP TABLE teams', 1));
  assert.throws(() => ledEventsSql(musicLead, "x' OR '1'='1", 1));
});
