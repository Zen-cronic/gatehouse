// D1 on the door routes: when two problems apply, 401, then 404, then 403, then 400, then 409.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, expectError } from '../helpers/api.mjs';
import { buyTickets, registerUser } from '../helpers/fixtures.mjs';
import {
  HEADER, allAttendees, brief, cancelEvent, checkIn, eventPath, fileForm, guestRow, importCsv, setupDoor, tinyGif, tinyPng, toCsv, uploadCover,
} from '../helpers/door.mjs';

describe('door routes: order of checks', () => {
  let ctx;
  let stranger;
  let tickets;

  before(async () => {
    ctx = await setupDoor({ quantity: 20 });
    stranger = await registerUser();
    const buyer = await registerUser();
    ({ tickets } = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 4));
  });

  test('D1: no token wins over an unknown org and event: 401', async () => {
    const path = eventPath(randomUUID(), randomUUID());
    expectError(await api('POST', `${path}/check-in`, { body: { code: 'x' } }), 401, 'unauthenticated');
    expectError(await api('GET', `${path}/attendees`), 401, 'unauthenticated');
    expectError(await api('GET', `${path}/attendees.csv`), 401, 'unauthenticated');
    expectError(await api('POST', `${path}/attendees/import`, { form: fileForm('x') }), 401, 'unauthenticated');
    expectError(await api('PUT', `${path}/cover`, { form: fileForm(tinyPng()) }), 401, 'unauthenticated');
  });

  test('D1: no token wins over an invalid body: 401', async () => {
    const path = eventPath(ctx.org.id, ctx.event.id);
    expectError(await api('POST', `${path}/check-in`, { body: '{not json' }), 401, 'unauthenticated');
    expectError(await api('GET', `${path}/attendees?limit=0`), 401, 'unauthenticated');
    expectError(await api('PUT', `${path}/cover`, { form: fileForm(tinyGif()) }), 401, 'unauthenticated');
    expectError(await api('POST', `${path}/attendees/import`, { body: { nope: 1 } }), 401, 'unauthenticated');
  });

  test('D1: a non-member with an invalid body gets 404, not 400', async () => {
    const path = eventPath(ctx.org.id, ctx.event.id);
    expectError(await api('POST', `${path}/check-in`, { token: stranger.token, body: {} }), 404, 'not_found');
    expectError(await api('POST', `${path}/check-in`, { token: stranger.token, body: '{not json' }), 404, 'not_found');
    expectError(await api('GET', `${path}/attendees?limit=0&cursor=nope`, { token: stranger.token }), 404, 'not_found');
    expectError(await uploadCover(stranger.token, ctx.org.id, ctx.event.id, tinyGif()), 404, 'not_found');
    expectError(await importCsv(stranger.token, ctx.org.id, ctx.event.id, 'no header here'), 404, 'not_found');
  });

  test('D1: a member with an unknown event and an invalid body gets 404, not 400', async () => {
    const path = eventPath(ctx.org.id, randomUUID());
    expectError(await api('POST', `${path}/check-in`, { token: ctx.owner.token, body: {} }), 404, 'not_found');
    expectError(await api('GET', `${path}/attendees?limit=0`, { token: ctx.staff.token }), 404, 'not_found');
    expectError(await api('PUT', `${path}/cover`, { token: ctx.owner.token, form: fileForm(tinyGif()) }), 404, 'not_found');
    expectError(await api('POST', `${path}/attendees/import`, { token: ctx.staff.token, form: fileForm('') }), 404, 'not_found');
    expectError(await api('GET', `${path}/attendees.csv`, { token: ctx.owner.token }), 404, 'not_found');
  });

  test('D1: a non-member scanning a code that is already checked in gets 404, not 409', async () => {
    const first = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[0].code);
    assert.equal(first.status, 200, brief(first));
    expectError(await checkIn(stranger.token, ctx.org.id, ctx.event.id, tickets[0].code), 404, 'not_found');
  });

  test('D1: an invalid body wins over a ticket state conflict: 400, not 409', async () => {
    const first = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[1].code);
    assert.equal(first.status, 200, brief(first));
    const res = await api('POST', `${eventPath(ctx.org.id, ctx.event.id)}/check-in`, {
      token: ctx.owner.token,
      body: { code: tickets[1].code, again: true },
    });
    expectError(res, 400, 'validation_error');
  });

  test('D1: on a cancelled event an invalid upload is a 400 before the 409', async () => {
    const gone = await setupDoor();
    const cancelled = await cancelEvent(gone.owner.token, gone.org.id, gone.event.id);
    assert.equal(cancelled.status, 200, brief(cancelled));
    expectError(await uploadCover(gone.owner.token, gone.org.id, gone.event.id, tinyGif()), 400, 'unsupported_media_type');
    expectError(await importCsv(gone.owner.token, gone.org.id, gone.event.id, 'wrong,header\n'), 400, 'validation_error');
    const empty = new FormData();
    empty.append('note', 'nothing');
    expectError(await api('POST', `${eventPath(gone.org.id, gone.event.id)}/attendees/import`, { token: gone.owner.token, form: empty }), 400, 'validation_error');
  });

  test('D1: on a cancelled event a non-member still gets 404, not 409', async () => {
    const gone = await setupDoor();
    await cancelEvent(gone.owner.token, gone.org.id, gone.event.id);
    expectError(await uploadCover(stranger.token, gone.org.id, gone.event.id, tinyPng()), 404, 'not_found');
    expectError(await importCsv(stranger.token, gone.org.id, gone.event.id, toCsv([HEADER, guestRow('Oriel Banerjee')])), 404, 'not_found');
  });

  test('D1: a file with a bad header on a sold-out event is a 400 before the 409', async () => {
    const full = await setupDoor({ quantity: 1 });
    const ok = await importCsv(full.owner.token, full.org.id, full.event.id, toCsv([HEADER, guestRow('Rowan Ibekwe')]));
    assert.equal(ok.status, 200, brief(ok));
    expectError(await importCsv(full.owner.token, full.org.id, full.event.id, toCsv([['email', 'name'], ['a@example.org', 'Tess Moreno']])), 400, 'validation_error');
    assert.equal((await allAttendees(full.owner.token, full.org.id, full.event.id)).length, 1);
  });
});
