// Addendum A, "Events and teams": team_id on event create. The team must be
// one of the same org (404 otherwise). Staff in teams may set no team or a
// team they cover; staff in no team and owners may set any team (A6).
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, uniq } from '../helpers/api.mjs';
import { localTime } from '../helpers/fixtures.mjs';
import { TEAM_KEYS, setupTeamOrg } from '../helpers/teams.mjs';
import {
  UNKNOWN_ID, eventDetail, expectForbidden, expectNotFound, expectStatus, orgEventsPath, walkOrgEvents,
} from '../helpers/team-access.mjs';

describe('team access: team_id on event create', () => {
  let fx;

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
  });

  // A valid create body with a title no other event has. `team` is left out
  // of the body when it is undefined.
  function body(team) {
    const out = {
      title: `Courtyard Recital ${uniq('ev')}`,
      description: 'Chamber music in the courtyard.',
      timezone: 'America/Toronto',
      starts_at_local: localTime(40, 18),
      ends_at_local: localTime(40, 20),
    };
    if (team !== undefined) out.team_id = team;
    return out;
  }

  const create = (userKey, team) => {
    const sent = body(team);
    return api('POST', orgEventsPath(fx.org.id), { token: fx.users[userKey].token, body: sent }).then((res) => ({ res, sent }));
  };

  async function ownerSeesTitle(title) {
    const res = await api('GET', `${orgEventsPath(fx.org.id)}?limit=100`, { token: fx.owner.token });
    expectStatus(res, 200, 'owner lists the events');
    return res.body.items.some((e) => e.title === title);
  }

  // [user, team key, expected status, why].
  const CASES = [
    ['memberMusic', 'music', 201, 'A6: a member sets their own team'],
    ['memberMusic', 'jazz', 201, 'A6: a member sets a team down the tree'],
    ['memberMusic', 'toronto', 403, 'A6: a member sets the parent team'],
    ['memberMusic', 'sports', 403, 'A6: a member sets a sibling team'],
    ['memberMusic', 'ottawa', 403, 'A6: a member sets a team of another root'],
    ['memberJazz', 'jazz', 201, 'A6: a member of a leaf team sets it'],
    ['memberJazz', 'music', 403, 'A6: a member of a leaf team sets its parent'],
    ['memberSports', 'jazz', 403, 'A6: a member of Sports sets Jazz'],
    ['leadToronto', 'toronto', 201, 'A6: a lead sets their own team'],
    ['leadToronto', 'jazz', 201, 'A6: a lead sets a team two levels down'],
    ['leadToronto', 'ottawa', 403, 'A6: a lead of one root sets the other root'],
    ['leadMusic', 'toronto', 403, 'A6: a lead sets the parent of their team'],
    ['leadOttawaMemberMusic', 'ottawa', 201, 'A6: a user in two teams sets the first'],
    ['leadOttawaMemberMusic', 'jazz', 201, 'A6: a user in two teams sets a team under the second'],
    ['leadOttawaMemberMusic', 'sports', 403, 'A6: a user in two teams sets a team under neither'],
    ['ownerInSports', 'ottawa', 201, 'rule 2: an owner who is a member of Sports sets a team of another root'],
  ];

  for (const [userKey, teamKey, status, why] of CASES) {
    test(`${why} (${userKey}, ${teamKey}): ${status === 201 ? '201 with team_id' : '403 forbidden, and nothing is created'}`, async () => {
      const { res, sent } = await create(userKey, fx.teams[teamKey].id);
      if (status === 201) {
        expectStatus(res, 201, why);
        assert.ok(res.body.event.team_id === fx.teams[teamKey].id, `team_id on the new event: ${brief(res)}`);
        assert.ok(res.body.event.status === 'draft', `the new event is a draft: ${brief(res)}`);
        return;
      }
      expectForbidden(res, why);
      assert.ok(!(await ownerSeesTitle(sent.title)), 'no event was created');
    });
  }

  for (const teamKey of TEAM_KEYS) {
    test(`staff in no team sets any team of the org (${teamKey}): 201`, async () => {
      const { res } = await create('staffNoTeam', fx.teams[teamKey].id);
      expectStatus(res, 201, teamKey);
      assert.ok(res.body.event.team_id === fx.teams[teamKey].id, `team_id on the new event: ${brief(res)}`);
    });
  }

  for (const userKey of ['owner', 'staffNoTeam', 'memberMusic', 'memberJazz', 'leadToronto', 'leadOttawaMemberMusic']) {
    test(`${userKey} creates an event with no team_id in the body: 201 with team_id null`, async () => {
      const { res } = await create(userKey);
      expectStatus(res, 201, userKey);
      assert.ok('team_id' in res.body.event && res.body.event.team_id === null, `team_id is null: ${brief(res)}`);
    });
  }

  for (const userKey of ['owner', 'memberMusic', 'staffNoTeam']) {
    test(`${userKey} creates an event with team_id null: 201 with team_id null`, async () => {
      const { res } = await create(userKey, null);
      expectStatus(res, 201, userKey);
      assert.ok(res.body.event.team_id === null, `team_id is null: ${brief(res)}`);
    });
  }

  for (const userKey of ['owner', 'ownerInSports', 'staffNoTeam', 'memberMusic', 'leadToronto']) {
    test(`A6: ${userKey} sets a team of another org: 404 not_found, and nothing is created`, async () => {
      const { res, sent } = await create(userKey, fx.other.team.id);
      expectNotFound(res, userKey);
      assert.ok(!(await ownerSeesTitle(sent.title)), 'no event was created');
    });

    test(`A6: ${userKey} sets a team that does not exist: 404 not_found, and nothing is created`, async () => {
      const { res, sent } = await create(userKey, UNKNOWN_ID);
      expectNotFound(res, userKey);
      assert.ok(!(await ownerSeesTitle(sent.title)), 'no event was created');
    });
  }

  test('the other org cannot use this org\'s team either: 404 not_found', async () => {
    const res = await api('POST', orgEventsPath(fx.other.org.id), { token: fx.other.owner.token, body: body(fx.teams.music.id) });
    expectNotFound(res, 'other owner with a team of this org');
  });

  test('a team_id that is not a string is refused with a 4xx and creates nothing', async () => {
    for (const bad of [42, true, ['x'], { id: 'x' }]) {
      const sent = body(bad);
      const res = await api('POST', orgEventsPath(fx.org.id), { token: fx.owner.token, body: sent });
      assert.ok(res.status === 400 || res.status === 404, `expected 400 or 404, got ${brief(res)}`);
      assert.ok(typeof res.body?.error?.code === 'string', `expected the error body, got ${brief(res)}`);
      assert.ok(!(await ownerSeesTitle(sent.title)), 'no event was created');
    }
  });

  test('a new event is seen at once by those who cover its team, and by nobody outside it', async () => {
    const { res } = await create('memberMusic', fx.teams.jazz.id);
    expectStatus(res, 201, 'create on Jazz');
    const id = res.body.event.id;
    for (const userKey of ['memberJazz', 'memberMusic', 'leadMusic', 'leadToronto', 'leadOttawaMemberMusic', 'staffNoTeam', 'owner']) {
      expectStatus(await eventDetail(fx.users[userKey].token, fx.org.id, id), 200, userKey);
    }
    expectNotFound(await eventDetail(fx.users.memberSports.token, fx.org.id, id), 'memberSports');
    const listed = await walkOrgEvents(fx.users.memberSports.token, fx.org.id);
    assert.ok(!listed.ids.includes(id), 'the member of Sports does not list it');
  });

  test('an event a member creates with no team is seen by every member', async () => {
    const { res } = await create('memberJazz');
    expectStatus(res, 201, 'create with no team');
    for (const userKey of ['memberSports', 'leadOttawaMemberMusic', 'memberJazz']) {
      expectStatus(await eventDetail(fx.users[userKey].token, fx.org.id, res.body.event.id), 200, userKey);
    }
  });

  test('a user who is not a member still gets 404, and no token 401, whatever team_id says', async () => {
    expectNotFound(await api('POST', orgEventsPath(fx.org.id), { token: fx.buyer.token, body: body(fx.teams.music.id) }), 'non-member');
    const anon = await api('POST', orgEventsPath(fx.org.id), { body: body(fx.teams.music.id) });
    assert.ok(anon.status === 401 && anon.body?.error?.code === 'unauthenticated', `expected 401 unauthenticated, got ${brief(anon)}`);
  });
});
