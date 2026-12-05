// Addendum A rules 2, 3, 4 and 6: check-in, the attendee list, CSV import,
// CSV export and the cover upload still work for members who cover the event.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { brief } from '../helpers/api.mjs';
import {
  HEADER, allAttendees, checkIn, exportCsv, guestRow, importCsv, tinyPng, toCsv, uploadCover,
} from '../helpers/door.mjs';
import { setupTeamOrg } from '../helpers/teams.mjs';
import { expectCode, expectStatus, readEvent } from '../helpers/team-access.mjs';

// The export header: the original six columns, or the same with `seat` after
// `ticket_type` (the second addendum). Rows are read by column name.
const EXPORT_HEADERS = [
  'ticket_id,email,name,ticket_type,status,checked_in_at',
  'ticket_id,email,name,ticket_type,seat,status,checked_in_at',
];

// [user, event they cover, index of the bought ticket they scan, why].
const COVERED = [
  ['memberMusic', 'music', 0, 'rule 6: a member at their own team\'s event'],
  ['memberMusic', 'jazz', 0, 'rule 6: a member at an event down the tree'],
  ['memberJazz', 'jazz', 1, 'rule 6: a member of a leaf team at its event'],
  ['memberSports', 'none', 0, 'covers: a member at an event with no team'],
  ['leadToronto', 'sports', 0, 'rule 4: a lead at an event of a child team'],
  ['leadMusic', 'jazz', 2, 'rule 4: a lead at an event of a child team'],
  ['leadOttawaMemberMusic', 'ottawa', 0, 'rule 4: a lead at their own team\'s event'],
  ['leadOttawaMemberMusic', 'music', 1, 'rule 4: a user in two teams at an event of the second'],
  ['staffNoTeam', 'ottawa', 1, 'rule 3: staff in no team'],
  ['staffNoTeam', 'toronto', 0, 'rule 3: staff in no team'],
  ['ownerInSports', 'ottawa', 2, 'rule 2: an owner who is a member of Sports, at an event of another root'],
  ['owner', 'toronto', 1, 'rule 2: an owner in no team'],
];

describe('team access: door routes for an event the caller covers', () => {
  let fx;

  before(async () => {
    fx = await setupTeamOrg({ tickets: 3 });
  });

  for (const [userKey, eventKey, ticketIndex, why] of COVERED) {
    test(`${why} (${userKey} at ${eventKey}): check-in answers 200 with the ticket checked in`, async () => {
      const target = fx.events[eventKey];
      const res = await checkIn(fx.users[userKey].token, fx.org.id, target.event.id, target.tickets[ticketIndex].code);
      expectStatus(res, 200, 'check-in');
      assert.ok(res.body.ticket.id === target.tickets[ticketIndex].id && res.body.ticket.status === 'checked_in', `the ticket is checked in: ${brief(res)}`);
    });

    test(`${why} (${userKey} at ${eventKey}): the attendee list answers 200 with this event's tickets`, async () => {
      const target = fx.events[eventKey];
      const attendees = await allAttendees(fx.users[userKey].token, fx.org.id, target.event.id);
      const ids = new Set(attendees.map((t) => t.id));
      assert.ok(target.tickets.every((t) => ids.has(t.id)), 'every bought ticket is listed');
      assert.ok(attendees.every((t) => t.event_id === target.event.id), 'only tickets of this event are listed');
    });

    test(`${why} (${userKey} at ${eventKey}): the CSV import answers 200 and issues the ticket`, async () => {
      const target = fx.events[eventKey];
      const row = guestRow('Cordelia Nwosu');
      const res = await importCsv(fx.users[userKey].token, fx.org.id, target.event.id, toCsv([HEADER, row]));
      expectStatus(res, 200, 'import');
      assert.ok(res.body.imported === 1 && Array.isArray(res.body.errors) && res.body.errors.length === 0, `one row imported: ${brief(res)}`);
      const attendees = await allAttendees(fx.owner.token, fx.org.id, target.event.id);
      assert.ok(attendees.some((t) => t.holder_email === row[0]), 'the imported guest is on the attendee list');
    });

    test(`${why} (${userKey} at ${eventKey}): the CSV export answers 200 text/csv with every ticket of the event`, async () => {
      const target = fx.events[eventKey];
      const { res, header, records } = await exportCsv(fx.users[userKey].token, fx.org.id, target.event.id);
      expectStatus(res, 200, 'export');
      assert.ok(String(res.headers.get('content-type')).startsWith('text/csv'), 'served as text/csv');
      assert.ok(EXPORT_HEADERS.includes(header.join(',')), 'the header row is one of the two the spec allows');
      const ids = new Set(records.map((r) => r.ticket_id));
      assert.ok(target.tickets.every((t) => ids.has(t.id)), 'every bought ticket is in the file');
    });

    test(`${why} (${userKey} at ${eventKey}): the cover upload answers 200 with cover_url`, async () => {
      const target = fx.events[eventKey];
      const res = await uploadCover(fx.users[userKey].token, fx.org.id, target.event.id, tinyPng(3));
      expectStatus(res, 200, 'cover upload');
      assert.ok(typeof res.body.cover_url === 'string' && res.body.cover_url.length > 0, `cover_url is set: ${brief(res)}`);
      const event = await readEvent(fx.owner.token, fx.org.id, target.event.id);
      assert.ok(event.cover_url === res.body.cover_url, 'the event shows the same cover_url');
    });
  }

  test('rule 8: the export of a covered event holds only that event\'s tickets, none of a hidden event', async () => {
    const { records } = await exportCsv(fx.users.memberMusic.token, fx.org.id, fx.events.music.event.id);
    const hidden = new Set([...fx.events.sports.tickets, ...fx.events.toronto.tickets, ...fx.events.ottawa.tickets].map((t) => t.id));
    assert.ok(records.length > 0, 'the file has rows');
    assert.ok(records.every((r) => !hidden.has(r.ticket_id)), 'no ticket of a hidden event is in the file');
  });

  test('the door rules are unchanged for a member who covers the event: a second scan is 409 already_checked_in', async () => {
    const target = fx.events.music;
    const { token } = fx.users.memberMusic;
    expectStatus(await checkIn(token, fx.org.id, target.event.id, target.tickets[2].code), 200, 'first scan');
    expectCode(await checkIn(token, fx.org.id, target.event.id, target.tickets[2].code), 409, 'already_checked_in', 'second scan');
  });

  test('the door rules are unchanged for a member who covers the event: a code of another event they cover is still 404 at this door', async () => {
    const res = await checkIn(fx.users.memberMusic.token, fx.org.id, fx.events.music.event.id, fx.events.none.tickets[2].code);
    expectCode(res, 404, 'not_found');
    const attendees = await allAttendees(fx.owner.token, fx.org.id, fx.events.none.event.id);
    assert.ok(attendees.find((t) => t.id === fx.events.none.tickets[2].id)?.status === 'valid', 'the ticket stays valid');
  });
});
