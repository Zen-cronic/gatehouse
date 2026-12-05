// Cancelling events, and what a cancelled event then refuses. Only the event's
// own state is checked here; orders, refunds and the waitlist are tested elsewhere.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType, publishEvent, localTime } from '../helpers/fixtures.mjs';
import {
  setupTeam, eventsPath, eventPath, ticketTypesPath, ticketTypePath, ticketTypeBody,
  getEvent, cancelEvent, listAll, assertEventShape, pngBlob, UNKNOWN_ID,
} from '../helpers/events.mjs';

let team;
// One cancelled event with a ticket type, shared by the read-only refusal tests.
let gone;
let goneTicketType;

async function draftWithTicketType(overrides = {}) {
  const event = await createEvent(team.owner.token, team.org.id, { title: 'Chalk Mural Weekend', ...overrides });
  const tt = await createTicketType(team.owner.token, team.org.id, event.id, { name: 'Wall section' });
  return { event, tt };
}

const cancel = (eventId, token = team.owner.token) => cancelEvent(token, team.org.id, eventId);

before(async () => {
  team = await setupTeam();
  const made = await draftWithTicketType({ title: 'Rained Out Mural Weekend' });
  await publishEvent(team.owner.token, team.org.id, made.event.id);
  const res = await cancel(made.event.id);
  assert.equal(res.status, 200, 'cancelling the shared event');
  gone = res.body.event;
  goneTicketType = made.tt;
});

test('an owner cancels a draft and gets 200 { event } with status cancelled', async () => {
  const { event } = await draftWithTicketType();
  const res = await cancel(event.id);
  assert.equal(res.status, 200);
  assertEventShape(res.body.event);
  assert.deepEqual(res.body.event, { ...event, status: 'cancelled' });
});

test('a draft with no ticket types can be cancelled', async () => {
  const event = await createEvent(team.owner.token, team.org.id, { title: 'Never Got Going' });
  const res = await cancel(event.id);
  assert.equal(res.status, 200);
  assert.equal(res.body.event.status, 'cancelled');
});

test('an owner cancels a published event; it leaves the public routes', async () => {
  const { event } = await draftWithTicketType();
  await publishEvent(team.owner.token, team.org.id, event.id);
  assert.equal((await api('GET', `/api/events/${event.id}`)).status, 200);
  const res = await cancel(event.id);
  assert.equal(res.status, 200);
  assert.equal(res.body.event.status, 'cancelled');
  expectError(await api('GET', `/api/events/${event.id}`), 404, 'not_found');
  const listed = await listAll(`/api/events?org=${team.org.slug}`);
  assert.ok(!listed.some((e) => e.id === event.id));
});

test('an event that has already started can be cancelled', async () => {
  const { event } = await draftWithTicketType({ starts_at_local: localTime(-1, 9), ends_at_local: localTime(20, 9) });
  await publishEvent(team.owner.token, team.org.id, event.id);
  const res = await cancel(event.id);
  assert.equal(res.status, 200);
  assert.equal(res.body.event.status, 'cancelled');
});

test('a staff member cannot cancel: 403 forbidden, and the event is unchanged', async () => {
  const { event } = await draftWithTicketType();
  await publishEvent(team.owner.token, team.org.id, event.id);
  expectError(await cancel(event.id, team.staff.token), 403, 'forbidden');
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.equal(read.event.status, 'published');
});

test('cancelling is saved: members see status cancelled in the detail and the list', async () => {
  const read = await getEvent(team.staff.token, team.org.id, gone.id);
  assert.equal(read.event.status, 'cancelled');
  const listed = await listAll(eventsPath(team.org.id), { token: team.staff.token });
  assert.equal(listed.find((e) => e.id === gone.id)?.status, 'cancelled');
});

test('D23: a cancelled event still shows its ticket types to members', async () => {
  const read = await getEvent(team.owner.token, team.org.id, gone.id);
  assert.deepEqual(read.ticket_types.map((t) => t.id), [goneTicketType.id]);
});

test('cancelling a cancelled event returns 409 event_cancelled', async () => {
  expectError(await cancel(gone.id), 409, 'event_cancelled');
});

test('editing a cancelled event returns 409 event_cancelled', async () => {
  expectError(
    await api('PATCH', eventPath(team.org.id, gone.id), { token: team.owner.token, body: { title: 'Back On' } }),
    409, 'event_cancelled',
  );
  const read = await getEvent(team.owner.token, team.org.id, gone.id);
  assert.equal(read.event.title, gone.title);
});

test('D22: PATCH {} on a cancelled event returns 409 event_cancelled', async () => {
  expectError(
    await api('PATCH', eventPath(team.org.id, gone.id), { token: team.owner.token, body: {} }),
    409, 'event_cancelled',
  );
  expectError(
    await api('PATCH', eventPath(team.org.id, gone.id), { token: team.staff.token, body: {} }),
    409, 'event_cancelled',
  );
});

test('D22: PATCH {} on a ticket type of a cancelled event returns 409 event_cancelled', async () => {
  expectError(
    await api('PATCH', ticketTypePath(team.org.id, gone.id, goneTicketType.id), { token: team.owner.token, body: {} }),
    409, 'event_cancelled',
  );
});

test('D22: a PATCH that repeats the stored values of a cancelled event returns 409 event_cancelled', async () => {
  expectError(
    await api('PATCH', eventPath(team.org.id, gone.id), { token: team.owner.token, body: { title: gone.title } }),
    409, 'event_cancelled',
  );
});

test('publishing a cancelled event returns 409 event_cancelled and it stays cancelled', async () => {
  expectError(
    await api('POST', `${eventPath(team.org.id, gone.id)}/publish`, { token: team.staff.token }),
    409, 'event_cancelled',
  );
  const read = await getEvent(team.owner.token, team.org.id, gone.id);
  assert.equal(read.event.status, 'cancelled');
  expectError(await api('GET', `/api/events/${gone.id}`), 404, 'not_found');
});

test('adding a ticket type to a cancelled event returns 409 event_cancelled', async () => {
  expectError(
    await api('POST', ticketTypesPath(team.org.id, gone.id), { token: team.owner.token, body: ticketTypeBody() }),
    409, 'event_cancelled',
  );
  const read = await getEvent(team.owner.token, team.org.id, gone.id);
  assert.equal(read.ticket_types.length, 1);
});

test('editing a ticket type of a cancelled event returns 409 event_cancelled', async () => {
  expectError(
    await api('PATCH', ticketTypePath(team.org.id, gone.id, goneTicketType.id), {
      token: team.staff.token, body: { price_cents: 100 },
    }),
    409, 'event_cancelled',
  );
  const read = await getEvent(team.owner.token, team.org.id, gone.id);
  assert.equal(read.ticket_types[0].price_cents, goneTicketType.price_cents);
});

test('D23: uploading a cover to a cancelled event returns 409 event_cancelled', async () => {
  const form = new FormData();
  form.append('file', pngBlob(), 'cover.png');
  expectError(
    await api('PUT', `${eventPath(team.org.id, gone.id)}/cover`, { token: team.owner.token, form }),
    409, 'event_cancelled',
  );
});

test('D23: importing attendees into a cancelled event returns 409 event_cancelled', async () => {
  const csv = `email,name,ticket_type\nodalys.ferreira@example.org,Odalys Ferreira,${goneTicketType.name}\n`;
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'attendees.csv');
  expectError(
    await api('POST', `${eventPath(team.org.id, gone.id)}/attendees/import`, { token: team.owner.token, form }),
    409, 'event_cancelled',
  );
});

test('D1: a staff member cancelling a cancelled event gets 403, not 409', async () => {
  expectError(await cancel(gone.id, team.staff.token), 403, 'forbidden');
});

test('D1: an invalid edit of a cancelled event is a 400, not a 409', async () => {
  expectError(
    await api('PATCH', eventPath(team.org.id, gone.id), { token: team.owner.token, body: { title: '' } }),
    400, 'validation_error',
  );
  expectError(
    await api('POST', ticketTypesPath(team.org.id, gone.id), { token: team.owner.token, body: ticketTypeBody({ quantity: 0 }) }),
    400, 'validation_error',
  );
});

test('two cancels at the same moment: one 200 and one 409 event_cancelled', async () => {
  const { event } = await draftWithTicketType();
  const results = await Promise.all([cancel(event.id), cancel(event.id)]);
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  expectError(results.find((r) => r.status === 409), 409, 'event_cancelled');
});

test('cancelling an unknown event returns 404 not_found', async () => {
  expectError(await cancel(UNKNOWN_ID), 404, 'not_found');
  expectError(await cancel('not-an-id'), 404, 'not_found');
});
