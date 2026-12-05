// Addendum A rule 8: check-in, the attendee list, CSV import, CSV export and
// the cover upload are 404, not 403, for staff who cannot see the event, and
// nothing happens at the door.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { api, brief } from '../helpers/api.mjs';
import {
  HEADER, allAttendees, checkIn, eventPath, fileForm, guestRow, tinyGif, tinyPng, toCsv,
} from '../helpers/door.mjs';
import { setupTeamOrg } from '../helpers/teams.mjs';
import { expectNotFound, readEvent } from '../helpers/team-access.mjs';

// [user, event they cannot see, why].
const HIDDEN = [
  ['memberMusic', 'sports', 'sideways'],
  ['memberMusic', 'toronto', 'up the tree'],
  ['memberJazz', 'music', 'up the tree'],
  ['memberSports', 'jazz', 'sideways and down'],
  ['leadMusic', 'toronto', 'up the tree, for a lead'],
  ['leadToronto', 'ottawa', 'another root, for a lead'],
  ['leadOttawaMemberMusic', 'sports', 'outside both of their teams'],
];

describe('team access: door routes for an event the caller cannot see', () => {
  let fx;

  // One call per door route, each of which would succeed for a member who
  // sees the event. The check-in uses a real, valid code of that event.
  const ROUTES = [
    ['check-in with a valid code of the event', (token, target) => checkIn(token, fx.org.id, target.event.id, target.tickets[0].code)],
    ['attendee list', (token, target) => api('GET', `${eventPath(fx.org.id, target.event.id)}/attendees`, { token })],
    ['CSV import', (token, target) => api('POST', `${eventPath(fx.org.id, target.event.id)}/attendees/import`, {
      token, form: fileForm(toCsv([HEADER, guestRow('Philippa Onyango')])),
    })],
    ['CSV export', (token, target) => api('GET', `${eventPath(fx.org.id, target.event.id)}/attendees.csv`, { token })],
    ['cover upload', (token, target) => api('PUT', `${eventPath(fx.org.id, target.event.id)}/cover`, {
      token, form: fileForm(tinyPng(), { filename: 'cover.png', type: 'image/png' }),
    })],
  ];

  before(async () => {
    fx = await setupTeamOrg({ tickets: 2 });
  });

  for (const [userKey, eventKey, why] of HIDDEN) {
    for (const [routeName, call] of ROUTES) {
      test(`rule 8: ${userKey} at the ${eventKey} event (${why}), ${routeName}: 404 not_found`, async () => {
        const res = await call(fx.users[userKey].token, fx.events[eventKey]);
        expectNotFound(res, `${userKey} ${routeName}`);
      });
    }
  }

  test('rule 8: nothing happened at the hidden doors: no check-in, no imported guest, no cover', async () => {
    for (const eventKey of new Set(HIDDEN.map(([, key]) => key))) {
      const target = fx.events[eventKey];
      const attendees = await allAttendees(fx.owner.token, fx.org.id, target.event.id);
      assert.ok(attendees.length === 2, `${eventKey}: still two tickets, got ${attendees.length}`);
      assert.ok(attendees.every((t) => t.status === 'valid' && t.checked_in_at === null), `${eventKey}: no ticket was checked in`);
      const event = await readEvent(fx.owner.token, fx.org.id, target.event.id);
      assert.ok(event.cover_url === null, `${eventKey}: no cover was stored`);
    }
  });

  test('rule 8: the export of a hidden event holds no CSV, only the error body', async () => {
    const res = await api('GET', `${eventPath(fx.org.id, fx.events.sports.event.id)}/attendees.csv`, { token: fx.users.memberMusic.token });
    expectNotFound(res, 'export');
    assert.ok(!res.text.includes('ticket_id'), 'no CSV header in the answer');
    assert.ok(!String(res.headers.get('content-type')).startsWith('text/csv'), 'not served as text/csv');
  });

  test('rule 8: a search on the attendee list of a hidden event is 404 too', async () => {
    const res = await api('GET', `${eventPath(fx.org.id, fx.events.sports.event.id)}/attendees?q=a&limit=1`, { token: fx.users.memberMusic.token });
    expectNotFound(res, 'attendees with q');
  });

  test('D1: 404 comes before 400 at a hidden door: a bad body, a bad file and a bad limit all answer 404', async () => {
    const { token } = fx.users.memberMusic;
    const base = eventPath(fx.org.id, fx.events.sports.event.id);
    expectNotFound(await api('POST', `${base}/check-in`, { token, body: {} }), 'check-in with no code');
    expectNotFound(await api('POST', `${base}/check-in`, { token, body: { code: 12 } }), 'check-in with a number');
    expectNotFound(await api('GET', `${base}/attendees?limit=0`, { token }), 'attendees with limit 0');
    expectNotFound(await api('POST', `${base}/attendees/import`, { token, form: fileForm('not,the,right,header\n') }), 'import with a bad header');
    expectNotFound(await api('POST', `${base}/attendees/import`, { token, body: { file: 'x' } }), 'import that is not multipart');
    expectNotFound(await api('PUT', `${base}/cover`, { token, form: fileForm(tinyGif(), { filename: 'cover.gif', type: 'image/gif' }) }), 'cover that is a GIF');
  });

  test('rule 8: a code of a hidden event answers like an unknown code, at a door the caller can use', async () => {
    const { token } = fx.users.memberMusic;
    const door = fx.events.music.event.id;
    const hiddenCode = await checkIn(token, fx.org.id, door, fx.events.sports.tickets[1].code);
    const unknownCode = await checkIn(token, fx.org.id, door, randomBytes(24).toString('hex'));
    expectNotFound(hiddenCode, 'code of the Sports event at the Music door');
    expectNotFound(unknownCode, 'unknown code at the Music door');
    assert.ok(hiddenCode.body.error.message === unknownCode.body.error.message, `the two messages are the same: ${brief(hiddenCode)}`);
  });

  test('rule 8: a code of a hidden event answers like an unknown code, at the door of the event with no team', async () => {
    const { token } = fx.users.memberJazz;
    const door = fx.events.none.event.id;
    const hiddenCode = await checkIn(token, fx.org.id, door, fx.events.toronto.tickets[1].code);
    const unknownCode = await checkIn(token, fx.org.id, door, randomBytes(24).toString('hex'));
    expectNotFound(hiddenCode, 'code of the Toronto event at the no-team door');
    expectNotFound(unknownCode, 'unknown code at the no-team door');
    assert.ok(hiddenCode.body.error.message === unknownCode.body.error.message, `the two messages are the same: ${brief(hiddenCode)}`);
  });

  test('rule 8: at a hidden door, a valid code, an unknown code and an unknown event all answer the same 404', async () => {
    const { token } = fx.users.memberMusic;
    const valid = await checkIn(token, fx.org.id, fx.events.sports.event.id, fx.events.sports.tickets[1].code);
    const unknown = await checkIn(token, fx.org.id, fx.events.sports.event.id, randomBytes(24).toString('hex'));
    const noEvent = await checkIn(token, fx.org.id, '00000000-0000-4000-8000-000000000000', fx.events.sports.tickets[1].code);
    for (const [label, res] of [['valid code', valid], ['unknown code', unknown], ['unknown event', noEvent]]) expectNotFound(res, label);
    assert.ok(
      valid.body.error.message === unknown.body.error.message && valid.body.error.message === noEvent.body.error.message,
      `the three messages are the same: ${brief(valid)}`,
    );
  });

  test('rule 8: the tickets whose codes were tried are still valid', async () => {
    for (const eventKey of ['sports', 'toronto']) {
      const attendees = await allAttendees(fx.owner.token, fx.org.id, fx.events[eventKey].event.id);
      assert.ok(attendees.every((t) => t.status === 'valid'), `${eventKey}: every ticket is still valid`);
    }
  });

  test('tenancy is unchanged: this org\'s restricted staff get 404 at the other org\'s door', async () => {
    const { token } = fx.users.memberMusic;
    const base = eventPath(fx.other.org.id, fx.other.event.id);
    expectNotFound(await api('GET', `${base}/attendees`, { token }), 'attendees');
    expectNotFound(await api('GET', `${base}/attendees.csv`, { token }), 'export');
    expectNotFound(await api('GET', `${eventPath(fx.org.id, fx.other.event.id)}/attendees`, { token }), 'the other event under this org');
  });
});
