// Addendum A rule 8: the org event list holds exactly the events the caller
// can see, oldest first, and pages over that filtered set.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { createEvent } from '../helpers/fixtures.mjs';
import { EVENT_KEYS, SEES, USER_KEYS, setupTeamOrg } from '../helpers/teams.mjs';
import {
  expectCode, expectStatus, expectedPages, namesOf, orgEventsPath, sameIds, walkOrgEvents,
} from '../helpers/team-access.mjs';

describe('team access: the org event list', () => {
  let fx;
  // Ids each user must get, in creation order.
  const expected = {};

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
    for (const userKey of USER_KEYS) {
      expected[userKey] = EVENT_KEYS.filter((k) => SEES[userKey].includes(k)).map((k) => fx.events[k].event.id);
    }
  });

  for (const userKey of USER_KEYS) {
    test(`rule 8: ${userKey} lists exactly the events they can see (${SEES[userKey].join(', ')}), oldest first`, async () => {
      const { ids } = await walkOrgEvents(fx.users[userKey].token, fx.org.id);
      assert.ok(
        ids.length === expected[userKey].length && ids.every((id, i) => id === expected[userKey][i]),
        `expected ${SEES[userKey].join(', ')}; got ${namesOf(fx, ids)}`,
      );
    });
  }

  for (const userKey of ['leadToronto', 'memberMusic', 'memberJazz', 'leadOttawaMemberMusic']) {
    test(`rule 8: ${userKey} pages over the filtered list one event at a time, with no short or empty page before the end`, async () => {
      const { ids, pageSizes } = await walkOrgEvents(fx.users[userKey].token, fx.org.id, 1);
      sameIds(ids, expected[userKey], 'every visible event once, in creation order');
      assert.deepEqual(pageSizes, expectedPages(expected[userKey].length, 1), 'one event on each page');
    });
  }

  test('rule 8: a page is filled from the visible events only (limit=2 for the lead of Toronto: 2, 2, 1)', async () => {
    const { ids, pageSizes } = await walkOrgEvents(fx.users.leadToronto.token, fx.org.id, 2);
    sameIds(ids, expected.leadToronto, 'the five visible events');
    assert.deepEqual(pageSizes, [2, 2, 1], 'page sizes');
  });

  test('rule 8: the first page of a restricted member starts at their first visible event and its cursor leads to the next one', async () => {
    const { token } = fx.users.memberSports;
    const first = await api('GET', `${orgEventsPath(fx.org.id)}?limit=1`, { token });
    expectStatus(first, 200, 'first page');
    sameIds(first.body.items.map((e) => e.id), [fx.events.sports.event.id], 'first page');
    assert.ok(typeof first.body.next_cursor === 'string', `a cursor for the rest: ${brief(first)}`);
    const second = await api('GET', `${orgEventsPath(fx.org.id)}?limit=1&cursor=${encodeURIComponent(first.body.next_cursor)}`, { token });
    expectStatus(second, 200, 'second page');
    sameIds(second.body.items.map((e) => e.id), [fx.events.none.event.id], 'second page');
  });

  test('rule 8: when every visible event fits on one page, next_cursor is null', async () => {
    const res = await api('GET', `${orgEventsPath(fx.org.id)}?limit=50`, { token: fx.users.memberJazz.token });
    expectStatus(res, 200, 'the list');
    sameIds(res.body.items.map((e) => e.id), expected.memberJazz, 'the two visible events');
    assert.ok(res.body.next_cursor === null, `next_cursor must be null: ${brief(res)}`);
  });

  test('every item carries team_id: the team\'s id, or null for the event with no team', async () => {
    const res = await api('GET', orgEventsPath(fx.org.id), { token: fx.owner.token });
    expectStatus(res, 200, 'the list');
    for (const key of EVENT_KEYS) {
      const item = res.body.items.find((e) => e.id === fx.events[key].event.id);
      assert.ok(item, `the ${key} event is listed for the owner`);
      assert.ok('team_id' in item, `the ${key} item has team_id`);
      const want = fx.events[key].teamKey ? fx.teams[fx.events[key].teamKey].id : null;
      assert.ok(item.team_id === want, `team_id of the ${key} item`);
    }
  });

  test('rule 8: drafts follow the same rule: a draft on Sports is listed for the member of Sports, not for the member of Music', async () => {
    const draft = await createEvent(fx.owner.token, fx.org.id, { title: 'Dockside Curling Bonspiel', team_id: fx.teams.sports.id });
    const sports = await walkOrgEvents(fx.users.memberSports.token, fx.org.id);
    const music = await walkOrgEvents(fx.users.memberMusic.token, fx.org.id);
    assert.ok(sports.ids.includes(draft.id), 'the member of Sports lists the draft');
    assert.ok(!music.ids.includes(draft.id), 'the member of Music does not list the draft');
    sameIds(music.ids, expected.memberMusic, 'the member of Music still lists their three events');
  });

  test('the list never holds an event of another org, for any user', async () => {
    for (const userKey of USER_KEYS) {
      const { ids } = await walkOrgEvents(fx.users[userKey].token, fx.org.id);
      assert.ok(!ids.includes(fx.other.event.id), `${userKey} must not list the other org's event`);
    }
  });

  test('D8: a limit under 1 is still 400 validation_error for a restricted member', async () => {
    expectCode(await api('GET', `${orgEventsPath(fx.org.id)}?limit=0`, { token: fx.users.memberMusic.token }), 400, 'validation_error');
  });

  test('a user who is not a member still gets 404 not_found on the list', async () => {
    expectCode(await api('GET', orgEventsPath(fx.org.id), { token: fx.buyer.token }), 404, 'not_found');
  });
});
