// Regression: price_cents, quantity and max_per_order take JSON integers only.
// A number that JSON parsing would round to a whole number in range is still
// refused when the text sent was not a whole number.
import { test } from 'node:test';
import { BASE_URL, expectError } from '../helpers/api.mjs';
import { createEvent, createOrg, registerUser } from '../helpers/fixtures.mjs';

async function postRaw(token, path, text) {
  const res = await fetch(BASE_URL + path, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: text,
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body, method: 'POST', path };
}

const cases = [
  ['price_cents just above the cap', '"price_cents": 100000000.000000001, "quantity": 10'],
  ['price_cents a hair under a whole number', '"price_cents": 2499.99999999999999999, "quantity": 10'],
  ['quantity just above a whole number', '"price_cents": 2500, "quantity": 1.0000000000000001'],
  ['max_per_order just above the cap', '"price_cents": 2500, "quantity": 10, "max_per_order": 1000.0000000000001'],
];

for (const [label, fields] of cases) {
  test(`${label} is 400 validation_error`, async () => {
    const owner = await registerUser({ name: 'Peregrine Mwangi' });
    const org = await createOrg(owner.token, { name: 'Lockkeeper Folk Night' });
    const event = await createEvent(owner.token, org.id);
    const path = `/api/orgs/${org.id}/events/${event.id}/ticket-types`;
    expectError(await postRaw(owner.token, path, `{"name": "Stalls", ${fields}}`), 400, 'validation_error');
  });
}
