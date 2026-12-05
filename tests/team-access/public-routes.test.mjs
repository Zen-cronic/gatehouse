// Addendum A: team_id is returned on every event object, the public ones
// included (A13), and null when unset. Rule 9: public routes are not affected
// by teams, whoever calls them.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { createEvent, createTicketType } from '../helpers/fixtures.mjs';
import { fetchCover, tinyPng, uploadCover } from '../helpers/door.mjs';
import { EVENT_KEYS, setupTeamOrg } from '../helpers/teams.mjs';
import { eventDetail, expectNotFound, expectStatus, orgEventPath, sameIds } from '../helpers/team-access.mjs';

describe('team access: public routes and team_id on event objects', () => {
  let fx;
  const teamOf = (key) => (fx.events[key].teamKey ? fx.teams[fx.events[key].teamKey].id : null);

  // The org's published events from the public list, following the cursor.
  async function publicList(token) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < 50; page += 1) {
      const res = await api('GET', `/api/events?org=${fx.org.slug}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
      expectStatus(res, 200, 'public list');
      items.push(...res.body.items);
      cursor = res.body.next_cursor;
      if (cursor === null) return items;
    }
    throw new Error('the public list never ended');
  }

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
  });

  for (const key of EVENT_KEYS) {
    test(`A13: the public detail of the ${key} event carries team_id (${key === 'none' ? 'null' : 'the team\'s id'})`, async () => {
      const res = await api('GET', `/api/events/${fx.events[key].event.id}`);
      expectStatus(res, 200, key);
      assert.ok('team_id' in res.body.event, `team_id is on the public event: ${brief(res)}`);
      assert.ok(res.body.event.team_id === teamOf(key), `team_id of the ${key} event: ${brief(res)}`);
    });
  }

  test('A13: every item of the public list carries team_id', async () => {
    const items = await publicList();
    sameIds(items.map((e) => e.id), EVENT_KEYS.map((k) => fx.events[k].event.id), 'the six published events');
    for (const key of EVENT_KEYS) {
      const item = items.find((e) => e.id === fx.events[key].event.id);
      assert.ok('team_id' in item && item.team_id === teamOf(key), `team_id of the ${key} item`);
    }
  });

  test('team_id is on the event in the create, detail, update, publish and cancel answers', async () => {
    const { token } = fx.owner;
    const created = await createEvent(token, fx.org.id, { title: 'Pier Lantern Parade', team_id: fx.teams.sports.id });
    assert.ok(created.team_id === fx.teams.sports.id, 'create');
    const base = orgEventPath(fx.org.id, created.id);
    const detail = await eventDetail(token, fx.org.id, created.id);
    expectStatus(detail, 200, 'detail');
    assert.ok(detail.body.event.team_id === fx.teams.sports.id, 'detail');
    const updated = await api('PATCH', base, { token, body: { title: 'Pier Lantern Parade at Dusk' } });
    expectStatus(updated, 200, 'update');
    assert.ok(updated.body.event.team_id === fx.teams.sports.id, 'update keeps team_id when it is not sent');
    await createTicketType(token, fx.org.id, created.id);
    const published = await api('POST', `${base}/publish`, { token });
    expectStatus(published, 200, 'publish');
    assert.ok(published.body.event.team_id === fx.teams.sports.id, 'publish');
    const cancelled = await api('POST', `${base}/cancel`, { token });
    expectStatus(cancelled, 200, 'cancel');
    assert.ok(cancelled.body.event.team_id === fx.teams.sports.id, 'cancel');
  });

  test('team_id is null, not missing, on an event with no team in the create, detail and update answers', async () => {
    const { token } = fx.owner;
    const created = await createEvent(token, fx.org.id, { title: 'Open Rehearsal Afternoon' });
    assert.ok('team_id' in created && created.team_id === null, 'create');
    const detail = await eventDetail(token, fx.org.id, created.id);
    expectStatus(detail, 200, 'detail');
    assert.ok('team_id' in detail.body.event && detail.body.event.team_id === null, 'detail');
    const updated = await api('PATCH', orgEventPath(fx.org.id, created.id), { token, body: { title: 'Open Rehearsal Morning' } });
    expectStatus(updated, 200, 'update');
    assert.ok('team_id' in updated.body.event && updated.body.event.team_id === null, 'update');
  });

  for (const [userKey, hidden] of [['memberMusic', 'sports'], ['memberJazz', 'toronto'], ['memberSports', 'ottawa'], ['leadToronto', 'ottawa']]) {
    test(`rule 9: ${userKey} reads the public detail of the ${hidden} event, which they cannot see as staff: 200`, async () => {
      const { token } = fx.users[userKey];
      const id = fx.events[hidden].event.id;
      expectNotFound(await eventDetail(token, fx.org.id, id), 'the org route');
      const res = await api('GET', `/api/events/${id}`, { token });
      expectStatus(res, 200, 'the public route');
      assert.ok(res.body.event.id === id && Array.isArray(res.body.ticket_types), `the public answer holds the event: ${brief(res)}`);
    });
  }

  test('rule 9: the public list holds every published event of the org for a restricted staff member', async () => {
    const want = EVENT_KEYS.map((k) => fx.events[k].event.id);
    for (const userKey of ['memberJazz', 'memberSports', 'leadMusic']) {
      const items = await publicList(fx.users[userKey].token);
      sameIds(items.map((e) => e.id), want, userKey);
    }
  });

  test('rule 9: the public cover of an event is served to anyone, also to staff who cannot see the event', async () => {
    const id = fx.events.sports.event.id;
    const png = tinyPng(7);
    expectStatus(await uploadCover(fx.owner.token, fx.org.id, id, png), 200, 'owner uploads the cover');
    for (const [who, token] of [['no token', undefined], ['memberMusic', fx.users.memberMusic.token], ['memberJazz', fx.users.memberJazz.token], ['a non-member', fx.buyer.token]]) {
      const res = await fetchCover(id, { token });
      assert.ok(res.status === 200, `${who}: expected 200, got status ${res.status}`);
      assert.ok(String(res.headers.get('content-type')).startsWith('image/png'), `${who}: served as image/png`);
      assert.ok(res.bytes.equals(png), `${who}: the bytes are the uploaded image`);
    }
    const detail = await api('GET', `/api/events/${id}`, { token: fx.users.memberMusic.token });
    expectStatus(detail, 200, 'public detail');
    assert.ok(typeof detail.body.event.cover_url === 'string', 'cover_url is set on the public event');
  });

  test('rule 9: a draft stays 404 on the public routes for everyone, its team\'s members included', async () => {
    const draft = await createEvent(fx.owner.token, fx.org.id, { title: 'Unannounced Loft Session', team_id: fx.teams.music.id });
    expectStatus(await eventDetail(fx.users.memberMusic.token, fx.org.id, draft.id), 200, 'the org route for a member of Music');
    expectNotFound(await api('GET', `/api/events/${draft.id}`, { token: fx.users.memberMusic.token }), 'public detail, member of Music');
    expectNotFound(await api('GET', `/api/events/${draft.id}`), 'public detail, no token');
    const cover = await fetchCover(draft.id, { token: fx.users.memberMusic.token });
    assert.ok(cover.status === 404 && cover.body?.error?.code === 'not_found', `public cover of a draft: status ${cover.status}`);
  });
});
