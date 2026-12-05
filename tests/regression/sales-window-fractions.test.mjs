// Regression: a sales window whose two ends fall in the same second is
// decided by the times as sent (D3), over HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createOrg, registerUser } from '../helpers/fixtures.mjs';

async function setup() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const event = await createEvent(owner.token, org.id);
  const path = `/api/orgs/${org.id}/events/${event.id}/ticket-types`;
  const create = (window) =>
    api('POST', path, { token: owner.token, body: { name: 'General admission', price_cents: 2500, quantity: 10, ...window } });
  return { create };
}

test('D3: an end later in the same second than the start is a valid window', async () => {
  const { create } = await setup();
  const res = await create({ sales_start: '2030-01-01T12:00:00.100Z', sales_end: '2030-01-01T12:00:00.900Z' });
  assert.equal(res.status, 201, res.text.slice(0, 200));
  assert.equal(res.body.ticket_type.sales_start, '2030-01-01T12:00:00Z');
  assert.equal(res.body.ticket_type.sales_end, '2030-01-01T12:00:00Z');
});

test('D3: an end earlier in the same second than the start is still a 400', async () => {
  const { create } = await setup();
  expectError(await create({ sales_start: '2030-01-01T12:00:00.900Z', sales_end: '2030-01-01T12:00:00.100Z' }), 400, 'validation_error');
  expectError(await create({ sales_start: '2030-01-01T12:00:00.500Z', sales_end: '2030-01-01T12:00:00.500Z' }), 400, 'validation_error');
});
