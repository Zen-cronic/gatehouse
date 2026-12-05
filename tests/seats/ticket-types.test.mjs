// Reserved seats: creating and editing seated ticket types (Addendum B, part 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { createTicketType, publishEvent, registerUser } from '../helpers/fixtures.mjs';
import {
  labels,
  draftEvent,
  postTicketType,
  patchTicketType,
  createSeatedType,
  holdSeats,
  memberTicketType,
} from '../helpers/seats.mjs';

const body = (extra) => ({ name: 'Orchestra', price_cents: 3000, ...extra });

async function typeCount(w) {
  const res = await api('GET', `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token });
  assert.equal(res.status, 200, `member event detail: ${brief(res)}`);
  return res.body.ticket_types.length;
}

test('S-TT1: a seated type is created from `seats`; quantity is the seat count, seated is true', async () => {
  const w = await draftEvent();
  const res = await postTicketType(w.owner.token, w.org.id, w.event.id, body({ seats: ['A12', 'BAL-3', 'c7'] }));
  assert.equal(res.status, 201, brief(res));
  const tt = res.body.ticket_type;
  assert.equal(tt.quantity, 3, brief(res));
  assert.equal(tt.seated, true, brief(res));
  assert.equal(tt.remaining, 3, brief(res));
});

test('S-TT2: label limits: 1 and 10 characters of letters, digits and hyphens are accepted', async () => {
  const w = await draftEvent();
  const res = await postTicketType(w.owner.token, w.org.id, w.event.id, body({ seats: ['Z', '7', 'ROW-ABC-12', 'aB-9'] }));
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.ticket_type.quantity, 4, brief(res));
});

test('S-TT3: exactly 5,000 seats is accepted', async () => {
  const w = await draftEvent();
  const res = await postTicketType(w.owner.token, w.org.id, w.event.id, body({ seats: labels(5000, 'S') }));
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.ticket_type.quantity, 5000, brief(res));
  assert.equal(res.body.ticket_type.remaining, 5000, brief(res));
});

const BAD = [
  ['an empty list', { seats: [] }],
  ['5,001 labels', { seats: labels(5001, 'S') }],
  ['a label of 11 characters', { seats: ['A1', 'ABCDEFGHIJK'] }],
  ['an empty label', { seats: ['A1', ''] }],
  ['a label with a space', { seats: ['A 1'] }],
  ['a label with an underscore', { seats: ['A_1'] }],
  ['a label with a dot', { seats: ['A.1'] }],
  ['a label that is a number', { seats: ['A1', 12] }],
  ['a label that is null', { seats: ['A1', null] }],
  ['the same label twice', { seats: ['A1', 'A2', 'A1'] }],
  ['the same label in another case', { seats: ['A1', 'a1'] }],
  ['seats as a string', { seats: 'A1,A2' }],
  ['seats as an object', { seats: { A1: true } }],
  ['both seats and quantity', { seats: ['A1', 'A2'], quantity: 2 }],
  ['neither seats nor quantity', {}],
];

for (const [label, extra] of BAD) {
  test(`S-TT4: ${label} is 400 validation_error and creates nothing`, async () => {
    const w = await draftEvent();
    const before = await typeCount(w);
    const res = await postTicketType(w.owner.token, w.org.id, w.event.id, body(extra));
    expectError(res, 400, 'validation_error');
    assert.equal(await typeCount(w), before, `no ticket type was created: ${brief(res)}`);
  });
}

test('S-TT5: an unseated type behaves as before and says seated: false', async () => {
  const w = await draftEvent();
  const res = await postTicketType(w.owner.token, w.org.id, w.event.id, { name: 'General Admission', price_cents: 1500, quantity: 40 });
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.ticket_type.seated, false, brief(res));
  assert.equal(res.body.ticket_type.quantity, 40, brief(res));
  assert.equal(res.body.ticket_type.remaining, 40, brief(res));
  const p = await patchTicketType(w.owner.token, w.org.id, w.event.id, res.body.ticket_type.id, { quantity: 25 });
  assert.equal(p.status, 200, brief(p));
  assert.equal(p.body.ticket_type.quantity, 25, brief(p));
  assert.equal(p.body.ticket_type.seated, false, brief(p));
});

test('S-TT6: `seated` is on every ticket type response: member detail, public detail and PATCH', async () => {
  const w = await draftEvent();
  const seated = await createSeatedType(w.owner.token, w.org.id, w.event.id, labels(3));
  const plain = await createTicketType(w.owner.token, w.org.id, w.event.id, { name: 'General Admission', quantity: 5 });
  await publishEvent(w.owner.token, w.org.id, w.event.id);
  const member = await api('GET', `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token });
  assert.equal(member.status, 200, brief(member));
  const pub = await api('GET', `/api/events/${w.event.id}`);
  assert.equal(pub.status, 200, brief(pub));
  for (const res of [member, pub]) {
    const byId = Object.fromEntries(res.body.ticket_types.map((t) => [t.id, t]));
    assert.equal(byId[seated.id]?.seated, true, brief(res));
    assert.equal(byId[seated.id]?.quantity, 3, brief(res));
    assert.equal(byId[plain.id]?.seated, false, brief(res));
  }
  const p = await patchTicketType(w.owner.token, w.org.id, w.event.id, seated.id, { name: 'Stalls' });
  assert.equal(p.status, 200, brief(p));
  assert.equal(p.body.ticket_type.seated, true, brief(p));
});

test('S-TT7: `remaining` of a seated type is the number of available seats', async () => {
  const w = await draftEvent();
  const tt = await createSeatedType(w.owner.token, w.org.id, w.event.id, labels(5));
  await publishEvent(w.owner.token, w.org.id, w.event.id);
  const buyer = await registerUser();
  await holdSeats(buyer.token, w.event.id, tt.id, ['A2', 'A4']);
  const pub = await api('GET', `/api/events/${w.event.id}`);
  assert.equal(pub.status, 200, brief(pub));
  const seen = pub.body.ticket_types.find((t) => t.id === tt.id);
  assert.equal(seen?.remaining, 3, brief(pub));
  assert.equal(seen?.quantity, 5, brief(pub));
});

for (const [label, patch] of [
  ['quantity', { quantity: 3 }],
  ['quantity equal to the seat count', { quantity: 4 }],
  ['seats', { seats: ['B1', 'B2'] }],
  ['seats and another field', { seats: ['B1'], name: 'Balcony' }],
  ['quantity and another field', { quantity: 9, name: 'Balcony' }],
]) {
  test(`S-TT8: PATCH with ${label} on a seated type is 400 and changes nothing`, async () => {
    const w = await draftEvent();
    const tt = await createSeatedType(w.owner.token, w.org.id, w.event.id, labels(4));
    const res = await patchTicketType(w.owner.token, w.org.id, w.event.id, tt.id, patch);
    expectError(res, 400, 'validation_error');
    const now = await memberTicketType(w.owner.token, w.org.id, w.event.id, tt.id);
    assert.equal(now.quantity, 4, `quantity unchanged after ${brief(res)}`);
    assert.equal(now.name, 'Orchestra', `name unchanged after ${brief(res)}`);
    assert.equal(now.seated, true, `still seated after ${brief(res)}`);
  });
}

test('S-TT9: PATCH of other fields on a seated type still works', async () => {
  const w = await draftEvent();
  const tt = await createSeatedType(w.owner.token, w.org.id, w.event.id, labels(4), { max_per_order: 4 });
  const res = await patchTicketType(w.owner.token, w.org.id, w.event.id, tt.id, { name: 'Balcony', price_cents: 4200, max_per_order: 2 });
  assert.equal(res.status, 200, brief(res));
  const got = res.body.ticket_type;
  assert.equal(got.name, 'Balcony', brief(res));
  assert.equal(got.price_cents, 4200, brief(res));
  assert.equal(got.max_per_order, 2, brief(res));
  assert.equal(got.quantity, 4, brief(res));
  assert.equal(got.seated, true, brief(res));
});
