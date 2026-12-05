// D1: when a request has several problems, the first that applies wins:
// 401, then 404, then 403, then 400, then 409.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType } from '../helpers/fixtures.mjs';
import {
  setupTeam, eventBody, ticketTypeBody, eventsPath, eventPath, ticketTypesPath, ticketTypePath,
  cancelEvent, getEvent, UNKNOWN_ID,
} from '../helpers/events.mjs';

let team;
// A draft with no ticket types: publishing it would be 409 no_ticket_types.
let empty;
// A cancelled event with one ticket type: every write would be 409 event_cancelled.
let gone;
let goneTicketType;

before(async () => {
  team = await setupTeam();
  empty = await createEvent(team.owner.token, team.org.id, { title: 'Nothing To Sell Yet' });
  gone = await createEvent(team.owner.token, team.org.id, { title: 'Struck From The Calendar' });
  goneTicketType = await createTicketType(team.owner.token, team.org.id, gone.id);
  const res = await cancelEvent(team.owner.token, team.org.id, gone.id);
  assert.equal(res.status, 200, 'cancelling the event');
});

const publishPath = (eventId) => `${eventPath(team.org.id, eventId)}/publish`;
const cancelPath = (eventId) => `${eventPath(team.org.id, eventId)}/cancel`;

test('D1: 401 before 404: no token on an unknown org', async () => {
  expectError(await api('GET', eventsPath(UNKNOWN_ID)), 401, 'unauthenticated');
  expectError(await api('POST', eventsPath(UNKNOWN_ID), { body: eventBody() }), 401, 'unauthenticated');
});

test('D1: 401 before 404: no token on an unknown event or ticket type', async () => {
  expectError(await api('GET', eventPath(team.org.id, UNKNOWN_ID)), 401, 'unauthenticated');
  expectError(await api('POST', publishPath(UNKNOWN_ID)), 401, 'unauthenticated');
  expectError(await api('POST', cancelPath(UNKNOWN_ID)), 401, 'unauthenticated');
  expectError(
    await api('PATCH', ticketTypePath(team.org.id, empty.id, UNKNOWN_ID), { body: { price_cents: 1 } }),
    401, 'unauthenticated',
  );
});

test('D1: 401 before 400: no token with an invalid body', async () => {
  expectError(await api('POST', eventsPath(team.org.id), { body: { title: '' } }), 401, 'unauthenticated');
  expectError(await api('PATCH', eventPath(team.org.id, empty.id), { body: { venue: 'x' } }), 401, 'unauthenticated');
  expectError(
    await api('POST', ticketTypesPath(team.org.id, empty.id), { body: ticketTypeBody({ quantity: 0 }) }),
    401, 'unauthenticated',
  );
});

test('D1: 401 before 409: no token on a state conflict', async () => {
  expectError(await api('POST', publishPath(empty.id)), 401, 'unauthenticated');
  expectError(await api('POST', cancelPath(gone.id)), 401, 'unauthenticated');
});

test('D1: 404 before 403: a staff member cancelling an unknown event', async () => {
  expectError(await api('POST', cancelPath(UNKNOWN_ID), { token: team.staff.token }), 404, 'not_found');
});

test('D1: 404 before 403: a staff member cancelling another org\'s event through their own org', async () => {
  const theirs = await createEvent(team.rival.token, team.rivalOrg.id, { title: 'Across The Street' });
  expectError(await api('POST', cancelPath(theirs.id), { token: team.staff.token }), 404, 'not_found');
});

test('D1: 404 before 400: a user who is not a member sending an invalid body', async () => {
  const { token } = team.outsider;
  expectError(await api('POST', eventsPath(team.org.id), { token, body: { title: '' } }), 404, 'not_found');
  expectError(await api('PATCH', eventPath(team.org.id, empty.id), { token, body: { title: '' } }), 404, 'not_found');
  expectError(
    await api('POST', ticketTypesPath(team.org.id, empty.id), { token, body: ticketTypeBody({ price_cents: -1 }) }),
    404, 'not_found',
  );
});

test('D1: 404 before 400: an owner sending an invalid body to an unknown event or ticket type', async () => {
  const { token } = team.owner;
  expectError(await api('PATCH', eventPath(team.org.id, UNKNOWN_ID), { token, body: { title: '' } }), 404, 'not_found');
  expectError(
    await api('POST', ticketTypesPath(team.org.id, UNKNOWN_ID), { token, body: ticketTypeBody({ quantity: 0 }) }),
    404, 'not_found',
  );
  expectError(
    await api('PATCH', ticketTypePath(team.org.id, empty.id, UNKNOWN_ID), { token, body: { quantity: 0 } }),
    404, 'not_found',
  );
});

test('D1: 404 before 400: a time in a spring-forward gap sent by a user who is not a member', async () => {
  const body = eventBody({ timezone: 'America/Toronto', starts_at_local: '2027-03-14T02:30', ends_at_local: '2027-03-14T05:00' });
  expectError(await api('POST', eventsPath(team.org.id), { token: team.outsider.token, body }), 404, 'not_found');
  expectError(await api('POST', eventsPath(team.org.id), { token: team.rival.token, body }), 404, 'not_found');
});

test('D1: 404 before 409: a user who is not a member publishing an event with no ticket types', async () => {
  expectError(await api('POST', publishPath(empty.id), { token: team.outsider.token }), 404, 'not_found');
  expectError(await api('POST', publishPath(empty.id), { token: team.rival.token }), 404, 'not_found');
});

test('D1: 404 before 409: a user who is not a member writing to a cancelled event', async () => {
  const { token } = team.rival;
  expectError(await api('POST', cancelPath(gone.id), { token }), 404, 'not_found');
  expectError(await api('PATCH', eventPath(team.org.id, gone.id), { token, body: { title: 'Revived' } }), 404, 'not_found');
  expectError(await api('POST', ticketTypesPath(team.org.id, gone.id), { token, body: ticketTypeBody() }), 404, 'not_found');
});

test('D1: 404 before 409: an unknown ticket type on a cancelled event', async () => {
  expectError(
    await api('PATCH', ticketTypePath(team.org.id, gone.id, UNKNOWN_ID), { token: team.owner.token, body: { price_cents: 1 } }),
    404, 'not_found',
  );
});

test('D1: 403 before 409: a staff member cancelling a cancelled event', async () => {
  expectError(await api('POST', cancelPath(gone.id), { token: team.staff.token }), 403, 'forbidden');
});

test('D1: 400 before 409: an invalid edit of a cancelled event', async () => {
  const { token } = team.owner;
  expectError(await api('PATCH', eventPath(team.org.id, gone.id), { token, body: { venue: 'x' } }), 400, 'validation_error');
  expectError(
    await api('PATCH', eventPath(team.org.id, gone.id), { token, body: { timezone: 'Nowhere/Land' } }),
    400, 'validation_error',
  );
});

test('D1: 400 before 409: an invalid ticket type on a cancelled event', async () => {
  const { token } = team.staff;
  expectError(
    await api('POST', ticketTypesPath(team.org.id, gone.id), { token, body: ticketTypeBody({ price_cents: -1 }) }),
    400, 'validation_error',
  );
  expectError(
    await api('PATCH', ticketTypePath(team.org.id, gone.id, goneTicketType.id), { token, body: { max_per_order: 0 } }),
    400, 'validation_error',
  );
});

test('D1: 400 invalid_local_time before 409: a gap time sent to a cancelled event', async () => {
  expectError(
    await api('PATCH', eventPath(team.org.id, gone.id), {
      token: team.owner.token,
      body: { timezone: 'America/Toronto', starts_at_local: '2027-03-14T02:30', ends_at_local: '2027-03-14T05:00' },
    }),
    400, 'invalid_local_time',
  );
});

test('every error in this area has the body { error: { code, message } }', async () => {
  const samples = [
    await api('GET', eventsPath(team.org.id)),
    await api('GET', eventPath(team.org.id, UNKNOWN_ID), { token: team.owner.token }),
    await api('POST', cancelPath(empty.id), { token: team.staff.token }),
    await api('POST', eventsPath(team.org.id), { token: team.owner.token, body: {} }),
    await api('POST', publishPath(empty.id), { token: team.owner.token }),
    await api('GET', `/api/events/${empty.id}`),
  ];
  assert.deepEqual(samples.map((r) => r.status), [401, 404, 403, 400, 409, 404]);
  for (const res of samples) {
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(typeof res.body.error.code, 'string');
    assert.equal(typeof res.body.error.message, 'string');
    assert.ok(res.body.error.message.length > 0);
  }
});

test('none of the refused requests changed anything', async () => {
  const draft = await getEvent(team.owner.token, team.org.id, empty.id);
  assert.deepEqual(draft.event, empty);
  assert.deepEqual(draft.ticket_types, []);
  const cancelled = await getEvent(team.owner.token, team.org.id, gone.id);
  assert.equal(cancelled.event.title, gone.title);
  assert.equal(cancelled.event.status, 'cancelled');
  assert.deepEqual(cancelled.ticket_types, [goneTicketType]);
});
