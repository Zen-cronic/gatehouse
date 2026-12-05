// Addendum A, "Events and teams": a member or plain staff changing an event's
// team_id gets 403 when they can see the event and 404 when they cannot (A8).
// Sending the current value is not a change (A7).
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, uniq } from '../helpers/api.mjs';
import { createEvent } from '../helpers/fixtures.mjs';
import { setupTeamOrg } from '../helpers/teams.mjs';
import {
  eventDetail, expectForbidden, expectNotFound, expectStatus, patchEvent, readEvent,
} from '../helpers/team-access.mjs';

describe('team access: changing team_id on update, members and plain staff', () => {
  let fx;

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
  });

  const draftOn = (teamKey) => createEvent(fx.owner.token, fx.org.id, {
    title: `Harvest Table Supper ${uniq('ev')}`,
    ...(teamKey ? { team_id: fx.teams[teamKey].id } : {}),
  });
  const teamId = (teamKey) => (teamKey ? fx.teams[teamKey].id : null);

  async function expectUnchanged(draft, teamKey, label) {
    const event = await readEvent(fx.owner.token, fx.org.id, draft.id);
    assert.ok(event.team_id === teamId(teamKey), `${label}: the event's team is still ${teamKey ?? 'none'}`);
    assert.ok(event.title === draft.title, `${label}: the title is unchanged`);
  }

  // [user, from, to, why]: the caller sees the event and leads nothing that helps.
  const FORBIDDEN = [
    ['memberMusic', 'music', 'jazz', 'A8: a member moves an event of their team to a child team'],
    ['memberMusic', 'jazz', 'music', 'A8: a member moves an event from a child team to their own'],
    ['memberMusic', 'music', 'sports', 'A8: a member moves an event to a team they cannot see'],
    ['memberMusic', 'music', null, 'A8: a member takes the team away'],
    ['memberMusic', null, 'music', 'A8: a member gives their team to an event that has none'],
    ['memberJazz', 'jazz', null, 'A8: a member of a leaf team takes the team away'],
    ['memberSports', null, 'sports', 'A8: a member of Sports gives Sports to an event that has none'],
    ['staffNoTeam', 'music', 'sports', 'A8: staff in no team move an event between teams'],
    ['staffNoTeam', 'ottawa', null, 'A8: staff in no team take the team away'],
    ['staffNoTeam', null, 'music', 'A8: staff in no team give a team to an event that has none'],
  ];

  for (const [userKey, from, to, why] of FORBIDDEN) {
    test(`${why} (${userKey}: ${from ?? 'no team'} to ${to ?? 'no team'}): 403 forbidden, and nothing changes`, async () => {
      const draft = await draftOn(from);
      expectStatus(await eventDetail(fx.users[userKey].token, fx.org.id, draft.id), 200, 'the caller can see the event');
      const res = await patchEvent(fx.users[userKey].token, fx.org.id, draft.id, { team_id: teamId(to) });
      expectForbidden(res, why);
      await expectUnchanged(draft, from, why);
    });
  }

  // [user, team of the event, team they send, why]: the caller cannot see the event.
  const HIDDEN = [
    ['memberMusic', 'toronto', 'music', 'a member moving a parent team\'s event to their own team'],
    ['memberMusic', 'sports', 'jazz', 'a member moving a sibling team\'s event'],
    ['memberMusic', 'ottawa', null, 'a member taking the team off an event of another root'],
    ['memberJazz', 'music', 'jazz', 'a member of a leaf team moving its parent\'s event down'],
    ['memberSports', 'jazz', 'sports', 'a member of Sports moving a Jazz event to Sports'],
  ];

  for (const [userKey, from, to, why] of HIDDEN) {
    test(`rule 8: ${why} (${userKey}): 404 not_found, and nothing changes`, async () => {
      const draft = await draftOn(from);
      const res = await patchEvent(fx.users[userKey].token, fx.org.id, draft.id, { team_id: teamId(to) });
      expectNotFound(res, why);
      await expectUnchanged(draft, from, why);
    });
  }

  test('a refused team change saves none of the other fields sent with it', async () => {
    const draft = await draftOn('music');
    expectForbidden(
      await patchEvent(fx.users.memberMusic.token, fx.org.id, draft.id, { team_id: fx.teams.jazz.id, title: 'Should Not Be Saved' }),
      'member of Music',
    );
    await expectUnchanged(draft, 'music', 'after the refusal');
  });

  // [user, team of the event, why].
  const SAME_VALUE = [
    ['memberMusic', 'music', 'a member on their own team\'s event'],
    ['memberMusic', 'jazz', 'a member on an event down the tree'],
    ['memberJazz', 'jazz', 'a member of a leaf team'],
    ['memberSports', null, 'a member on an event with no team (null stays null)'],
    ['staffNoTeam', 'ottawa', 'staff in no team'],
    ['staffNoTeam', null, 'staff in no team on an event with no team'],
    ['leadMusic', 'music', 'a lead on their own team\'s event'],
    ['leadMusic', null, 'a lead on an event with no team'],
    ['leadOttawaMemberMusic', 'music', 'a lead elsewhere who is a member here'],
    ['owner', 'sports', 'the owner'],
  ];

  for (const [userKey, teamKey, why] of SAME_VALUE) {
    test(`A7: sending the current team_id is not a change: ${why} (${userKey}, ${teamKey ?? 'no team'}): 200`, async () => {
      const draft = await draftOn(teamKey);
      const res = await patchEvent(fx.users[userKey].token, fx.org.id, draft.id, { team_id: teamId(teamKey) });
      expectStatus(res, 200, why);
      assert.ok(res.body.event.team_id === teamId(teamKey), `team_id is the same: ${brief(res)}`);
    });
  }

  test('A7: the current team_id sent with other fields saves those fields', async () => {
    const draft = await draftOn('music');
    const res = await patchEvent(fx.users.memberMusic.token, fx.org.id, draft.id, {
      team_id: fx.teams.music.id, title: 'Harvest Table Supper, Second Seating',
    });
    expectStatus(res, 200, 'member of Music');
    assert.ok(res.body.event.title === 'Harvest Table Supper, Second Seating', `the title changed: ${brief(res)}`);
    assert.ok(res.body.event.team_id === fx.teams.music.id, `the team did not: ${brief(res)}`);
  });

  test('A7 holds only for those who may update the event: the current team_id on a hidden event is still 404', async () => {
    const draft = await draftOn('sports');
    expectNotFound(
      await patchEvent(fx.users.memberMusic.token, fx.org.id, draft.id, { team_id: fx.teams.sports.id }),
      'member of Music on a Sports event',
    );
  });

  test('a member still edits the other fields of an event they cover, and its team stays', async () => {
    const draft = await draftOn('jazz');
    const res = await patchEvent(fx.users.memberMusic.token, fx.org.id, draft.id, { description: 'Bring a dish to share.' });
    expectStatus(res, 200, 'member of Music on a Jazz event');
    assert.ok(res.body.event.description === 'Bring a dish to share.' && res.body.event.team_id === fx.teams.jazz.id, `description saved, team kept: ${brief(res)}`);
  });

  test('a user who is not a member gets 404 whatever team_id they send', async () => {
    const draft = await draftOn('music');
    expectNotFound(await patchEvent(fx.buyer.token, fx.org.id, draft.id, { team_id: fx.teams.music.id }), 'non-member, same team');
    expectNotFound(await patchEvent(fx.other.owner.token, fx.org.id, draft.id, { team_id: fx.other.team.id }), 'other owner, their own team');
    await expectUnchanged(draft, 'music', 'after both');
  });
});
