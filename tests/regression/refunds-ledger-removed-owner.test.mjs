// Regression: the ledger is returned only from a read in which the caller is
// an owner of the org. An owner who is removed or demoted while their ledger
// requests are in flight gets 404 or 403, and never a response that shows a
// payment made after they lost the role.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, addMember, buyTickets } from '../helpers/fixtures.mjs';
import { getLedger, paidOrderSetup } from '../helpers/refunds.mjs';

const PRICE = 1900;

async function withSecondOwner() {
  const s = await paidOrderSetup({ quantity: 1, stock: 20, price_cents: PRICE });
  const second = await registerUser();
  const added = await addMember(s.owner.token, s.org.id, second.email, 'owner');
  assert.equal(added.status, 201, added.text);
  const before = await getLedger(second.token, s.org.id);
  assert.equal(before.status, 200, before.text);
  assert.equal(before.body.summary.gross_cents, PRICE);
  return { ...s, second };
}

// Reads the ledger over and over until told to stop, and returns every answer.
function keepReading(token, orgId, readers = 8) {
  let stop = false;
  const answers = [];
  const loops = Array.from({ length: readers }, async () => {
    while (!stop) answers.push(await getLedger(token, orgId));
  });
  return { answers, finish: async () => { stop = true; await Promise.all(loops); } };
}

test('an owner removed while reading the ledger never sees a payment made after the removal', async () => {
  const s = await withSecondOwner();
  const reading = keepReading(s.second.token, s.org.id);
  const removed = await api('DELETE', `/api/orgs/${s.org.id}/members/${s.second.user.id}`, { token: s.owner.token });
  assert.equal(removed.status, 204, removed.text);
  const late = await registerUser();
  await buyTickets(late.token, s.event.id, s.ticketType.id, 2);
  await reading.finish();

  assert.ok(reading.answers.length > 0);
  for (const res of reading.answers) {
    if (res.status === 200) {
      assert.equal(res.body.summary.gross_cents, PRICE, 'a 200 shows only what existed while the caller was an owner');
      assert.equal(res.body.items.length, 1);
    } else {
      expectError(res, 404, 'not_found');
    }
  }
  expectError(await getLedger(s.second.token, s.org.id), 404, 'not_found');
  const owner = await getLedger(s.owner.token, s.org.id);
  assert.equal(owner.body.summary.gross_cents, 3 * PRICE, 'the remaining owner sees the new payment');
});

test('an owner demoted to staff while reading the ledger gets 403 from then on', async () => {
  const s = await withSecondOwner();
  const reading = keepReading(s.second.token, s.org.id);
  const demoted = await api('PATCH', `/api/orgs/${s.org.id}/members/${s.second.user.id}`, {
    token: s.owner.token,
    body: { role: 'staff' },
  });
  assert.equal(demoted.status, 200, demoted.text);
  const late = await registerUser();
  await buyTickets(late.token, s.event.id, s.ticketType.id, 1);
  await reading.finish();

  for (const res of reading.answers) {
    if (res.status === 200) assert.equal(res.body.summary.gross_cents, PRICE);
    else expectError(res, 403, 'forbidden');
  }
  expectError(await getLedger(s.second.token, s.org.id), 403, 'forbidden');
});
