// Addendum B part 4: the transfer body. to_email must be a valid email and
// different from the current holder's, whatever the letter case; anything else
// in the body is a 400. A refused transfer changes nothing.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  freshEmail, mustTransfer, postTransfer, readTicket, refused, sameCode, transfer, transferWorld,
} from '../helpers/transfers.mjs';

describe('transfer body', () => {
  let w;
  let ticket;

  before(async () => {
    w = await transferWorld({ tickets: 3 });
    [ticket] = w.tickets;
  });

  // The ticket is still the buyer's, never passed on, with the code it had.
  async function untouched() {
    const now = await readTicket(w.buyer.token, ticket.id);
    assert.ok(now.holder_email === w.buyer.email, 'the buyer still holds the ticket');
    assert.ok(now.transfer_count === 0, 'the refused transfer was not counted');
    assert.ok(now.status === 'valid', 'the ticket is still valid');
    sameCode(now.code, ticket.code, 'the code did not change');
  }

  const invalid = [
    ['a word with no @', 'not-an-email'],
    ['an empty string', ''],
    ['a domain with no local part', '@example.org'],
    ['a local part with no domain', 'someone@'],
    ['a space inside', 'some one@example.org'],
    ['a number', 42],
    ['true', true],
    ['null', null],
    ['a list', ['friend@example.org']],
    ['an object', { email: 'friend@example.org' }],
  ];
  for (const [label, value] of invalid) {
    test(`T8: to_email that is ${label}: 400 validation_error`, async () => {
      refused(await transfer(w.buyer.token, ticket.id, value), 400, 'validation_error');
      await untouched();
    });
  }

  test('T8 D4: to_email with spaces around it: 400 validation_error', async () => {
    refused(await transfer(w.buyer.token, ticket.id, ` ${freshEmail()} `), 400, 'validation_error');
    await untouched();
  });

  test('T8 D11: to_email longer than 254 characters: 400 validation_error', async () => {
    const long = `${'a'.repeat(250)}@example.org`;
    refused(await transfer(w.buyer.token, ticket.id, long), 400, 'validation_error');
    await untouched();
  });

  test('T8: to_email missing from the body: 400 validation_error', async () => {
    refused(await postTransfer(w.buyer.token, ticket.id, {}), 400, 'validation_error');
    await untouched();
  });

  test('T8 D6: no body at all: 400 validation_error', async () => {
    refused(await postTransfer(w.buyer.token, ticket.id, undefined), 400, 'validation_error');
    await untouched();
  });

  test('D6: malformed JSON: 400 validation_error', async () => {
    refused(await postTransfer(w.buyer.token, ticket.id, '{"to_email": '), 400, 'validation_error');
    await untouched();
  });

  for (const [label, body] of [['a list', [{ to_email: 'friend@example.org' }]], ['a string', '"friend@example.org"'], ['null', 'null']]) {
    test(`D6: a body that is ${label}, not an object: 400 validation_error`, async () => {
      refused(await postTransfer(w.buyer.token, ticket.id, body), 400, 'validation_error');
      await untouched();
    });
  }

  test("T8: to_email equal to the holder's own email: 400 validation_error", async () => {
    refused(await transfer(w.buyer.token, ticket.id, w.buyer.email), 400, 'validation_error');
    await untouched();
  });

  test("T8: to_email equal to the holder's own email in upper case: 400 validation_error", async () => {
    refused(await transfer(w.buyer.token, ticket.id, w.buyer.email.toUpperCase()), 400, 'validation_error');
    await untouched();
  });

  test("T8: to_email equal to the holder's own email in mixed case: 400 validation_error", async () => {
    const mixed = [...w.buyer.email].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join('');
    assert.notEqual(mixed, w.buyer.email);
    refused(await transfer(w.buyer.token, ticket.id, mixed), 400, 'validation_error');
    await untouched();
  });

  for (const extra of [{ note: 'for your birthday' }, { holder_name: 'Someone Else' }, { code: 'chosen-by-the-caller' }, { transfer_count: 0 }, { status: 'valid' }]) {
    test(`D2: the unknown field ${Object.keys(extra)[0]} beside a good to_email: 400 validation_error`, async () => {
      refused(await postTransfer(w.buyer.token, ticket.id, { to_email: freshEmail(), ...extra }), 400, 'validation_error');
      await untouched();
    });
  }

  test('D2: a body with only an unknown field: 400 validation_error', async () => {
    refused(await postTransfer(w.buyer.token, ticket.id, { email: freshEmail() }), 400, 'validation_error');
    await untouched();
  });

  test('D1: a caller who is not the holder gets 404 before the body is looked at', async () => {
    expectError(await postTransfer(w.stranger.token, ticket.id, {}), 404, 'not_found');
    expectError(await transfer(w.stranger.token, ticket.id, 'not-an-email'), 404, 'not_found');
    expectError(await postTransfer(w.owner.token, ticket.id, { to_email: freshEmail(), note: 'x' }), 404, 'not_found');
    expectError(await postTransfer(w.stranger.token, ticket.id, '{"to_email": '), 404, 'not_found');
    await untouched();
  });

  test('D1: no token with a bad body is 401', async () => {
    expectError(await postTransfer(undefined, ticket.id, {}), 401, 'unauthenticated');
  });

  test("T8: after a transfer, the new holder's own email is refused in any case, and the old holder's is accepted", async () => {
    const t = w.tickets[1];
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, t.id, friend.email);
    refused(await transfer(friend.token, t.id, friend.email), 400, 'validation_error');
    refused(await transfer(friend.token, t.id, friend.email.toUpperCase()), 400, 'validation_error');
    const still = await readTicket(friend.token, t.id);
    assert.ok(still.transfer_count === 1, 'the refused transfers were not counted');
    const back = await mustTransfer(friend.token, t.id, w.buyer.email.toUpperCase());
    assert.equal(back.holder_email.toLowerCase(), w.buyer.email);
    assert.ok(back.transfer_count === 2, 'transfer_count is 2');
    const now = await readTicket(w.buyer.token, t.id);
    assert.equal(now.holder_email.toLowerCase(), w.buyer.email);
  });

  test('a good transfer after refused ones still works and counts once', async () => {
    const t = w.tickets[2];
    refused(await transfer(w.buyer.token, t.id, 'not-an-email'), 400, 'validation_error');
    refused(await postTransfer(w.buyer.token, t.id, {}), 400, 'validation_error');
    const to = freshEmail();
    const moved = await mustTransfer(w.buyer.token, t.id, to);
    assert.equal(moved.holder_email, to);
    assert.ok(moved.transfer_count === 1, 'only the transfer that succeeded is counted');
  });
});
