// Regression: publish and cancel take no body. An empty body or `{}` is
// fine; malformed JSON or an unknown field is 400 validation_error (D2, D6),
// after the access checks and before the event changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { createEvent, createOrg, createTicketType, registerUser } from '../helpers/fixtures.mjs';

async function setup() {
  const owner = await registerUser({ name: 'Ottoline Faraday' });
  const org = await createOrg(owner.token, { name: 'Quayside Lantern Club' });
  const draft = async () => {
    const event = await createEvent(owner.token, org.id, { title: 'Harbour Lights' });
    await createTicketType(owner.token, org.id, event.id);
    return event;
  };
  const path = (eventId, action) => `/api/orgs/${org.id}/events/${eventId}/${action}`;
  const status = async (eventId) => (await api('GET', `/api/orgs/${org.id}/events/${eventId}`, { token: owner.token })).body.event.status;
  return { owner, org, draft, path, status };
}

for (const action of ['publish', 'cancel']) {
  test(`${action}: malformed JSON is 400 and changes nothing`, async () => {
    const { owner, draft, path, status } = await setup();
    const event = await draft();
    expectError(await api('POST', path(event.id, action), { token: owner.token, body: '{' }), 400, 'validation_error');
    assert.equal(await status(event.id), 'draft');
  });

  test(`${action}: an unknown field is 400 and changes nothing`, async () => {
    const { owner, draft, path, status } = await setup();
    const event = await draft();
    expectError(await api('POST', path(event.id, action), { token: owner.token, body: { force: true } }), 400, 'validation_error');
    expectError(await api('POST', path(event.id, action), { token: owner.token, body: [] }), 400, 'validation_error');
    assert.equal(await status(event.id), 'draft');
  });

  test(`${action}: no body and {} both work`, async () => {
    const { owner, draft, path } = await setup();
    const a = await draft();
    const b = await draft();
    const none = await api('POST', path(a.id, action), { token: owner.token });
    assert.equal(none.status, 200, brief(none));
    const empty = await api('POST', path(b.id, action), { token: owner.token, body: {} });
    assert.equal(empty.status, 200, brief(empty));
  });
}

for (const action of ['publish', 'cancel']) {
  test(`${action}: {} with a character JSON does not count as whitespace is 400`, async () => {
    const { owner, draft, path, status } = await setup();
    const event = await draft();
    for (const text of ['{}\u00a0', '\u000b{}', '\u00a0']) {
      expectError(await api('POST', path(event.id, action), { token: owner.token, body: text }), 400, 'validation_error');
    }
    assert.equal(await status(event.id), 'draft');
  });

  test(`${action}: {} surrounded by JSON whitespace works`, async () => {
    const { owner, draft, path } = await setup();
    const event = await draft();
    const res = await api('POST', path(event.id, action), { token: owner.token, body: ' \t\r\n{ }\n' });
    assert.equal(res.status, 200, brief(res));
  });
}

test('D1: a bad body from a staff member cancelling is still 403', async () => {
  const { owner, org, draft, path } = await setup();
  const staff = await registerUser({ name: 'Lysander Okoro' });
  await api('POST', `/api/orgs/${org.id}/members`, { token: owner.token, body: { email: staff.email, role: 'staff' } });
  const event = await draft();
  expectError(await api('POST', path(event.id, 'cancel'), { token: staff.token, body: '{' }), 403, 'forbidden');
});
