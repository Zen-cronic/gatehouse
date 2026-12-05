// Addendum B part 4: the code after a transfer. The old code stops working at
// once, the new one lets the new holder in, and only the new holder and the
// org's owner and staff see it.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  attendeeOf, brief, checkIn, differentCode, freshEmail, getTicket, hasCode, leaks, mustTransfer, myTickets, readTicket, sameCode,
  transfer, transferWorld,
} from '../helpers/transfers.mjs';

describe('the code after a transfer', () => {
  let w;

  before(async () => {
    w = await transferWorld({ tickets: 7 });
  });

  const door = (who, code) => checkIn(who.token, w.org.id, w.event.id, code);
  const orgView = (who, ticketId) => attendeeOf(who.token, w.org.id, w.event.id, ticketId);

  test('T13: the old code stops working at once: check-in with it is 404, like an unknown code', async () => {
    const t = w.tickets[0];
    const friend = await registerUser();
    const [moved, unknown] = [await transfer(w.buyer.token, t.id, friend.email), await door(w.owner, randomBytes(24).toString('hex'))];
    assert.ok(moved.status === 200, brief(moved));
    expectError(unknown, 404, 'not_found');
    const old = await door(w.owner, t.code);
    expectError(old, 404, 'not_found');
    assert.ok(
      old.body.error.code === unknown.body.error.code && old.body.error.message === unknown.body.error.message,
      'the old code is answered exactly like a code that never existed',
    );
    expectError(await door(w.staff, t.code), 404, 'not_found');
    const now = await readTicket(friend.token, t.id);
    assert.equal(now.status, 'valid', 'the refused check-ins did not let anyone in');
    assert.equal(now.checked_in_at, null);
  });

  test('T13 T11: the new code checks the new holder in', async () => {
    const t = w.tickets[1];
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, t.id, friend.email);
    const now = await readTicket(friend.token, t.id);
    differentCode(now.code, t.code, 'the transfer issued a new code');
    const res = await door(w.staff, now.code);
    assert.ok(res.status === 200, brief(res));
    assert.equal(res.body.ticket.id, t.id);
    assert.equal(res.body.ticket.status, 'checked_in');
    assert.equal(res.body.ticket.holder_email, friend.email);
    assert.ok(res.body.ticket.transfer_count === 1, 'the check-in answer shows transfer_count 1');
    expectError(await door(w.staff, now.code), 409, 'already_checked_in');
    expectError(await door(w.staff, t.code), 404, 'not_found');
    const after = await readTicket(friend.token, t.id);
    assert.equal(after.status, 'checked_in');
  });

  test('T13: after two transfers neither earlier code works, and the latest does', async () => {
    const t = w.tickets[2];
    const first = await registerUser();
    const second = await registerUser();
    await mustTransfer(w.buyer.token, t.id, first.email);
    const middle = (await readTicket(first.token, t.id)).code;
    await mustTransfer(first.token, t.id, second.email);
    const latest = (await readTicket(second.token, t.id)).code;
    differentCode(middle, t.code);
    differentCode(latest, middle);
    differentCode(latest, t.code);
    expectError(await door(w.owner, t.code), 404, 'not_found');
    expectError(await door(w.owner, middle), 404, 'not_found');
    const res = await door(w.owner, latest);
    assert.ok(res.status === 200, brief(res));
    assert.equal(res.body.ticket.holder_email, second.email);
  });

  test('T13: a transfer that was refused leaves the code working', async () => {
    const t = w.tickets[3];
    const bad = await transfer(w.buyer.token, t.id, 'not-an-email');
    assert.ok(bad.status === 400, brief(bad));
    expectError(await transfer(w.stranger.token, t.id, freshEmail()), 404, 'not_found');
    const res = await door(w.owner, t.code);
    assert.ok(res.status === 200, brief(res));
    assert.equal(res.body.ticket.holder_email, w.buyer.email);
  });

  test('T16: the new holder sees the new code in the ticket read and in /api/me/tickets', async () => {
    const t = w.tickets[4];
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, t.id, friend.email);
    const read = await readTicket(friend.token, t.id);
    assert.ok(hasCode(read), 'the ticket read has a code');
    const listed = (await myTickets(friend.token)).find((x) => x.id === t.id);
    assert.ok(listed, 'the ticket is in /api/me/tickets');
    sameCode(listed.code, read.code, 'the list shows the same code as the read');
    sameCode((await orgView(w.owner, t.id)).code, read.code, 'it is the code the org has for the ticket');
  });

  test('T16: the owner and staff see the new code in the attendee list and in the check-in answer', async () => {
    const t = w.tickets[5];
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, t.id, friend.email);
    const asOwner = await orgView(w.owner, t.id);
    const asStaff = await orgView(w.staff, t.id);
    assert.ok(hasCode(asOwner) && hasCode(asStaff), 'the attendee list shows a code to the owner and to staff');
    sameCode(asOwner.code, asStaff.code);
    differentCode(asOwner.code, t.code, 'the attendee list shows the new code, not the old one');
    assert.equal(asOwner.holder_email, friend.email);
    const res = await door(w.staff, asStaff.code);
    assert.ok(res.status === 200, brief(res));
    sameCode(res.body.ticket.code, asOwner.code, 'the check-in answer carries the code that was scanned');
  });

  test('T16: nobody else sees the new code: not the previous holder, not a stranger', async () => {
    const t = w.tickets[6];
    const friend = await registerUser();
    const moved = await transfer(w.buyer.token, t.id, friend.email);
    assert.ok(moved.status === 200, brief(moved));
    const { code } = await readTicket(friend.token, t.id);
    assert.ok(!leaks(moved, code), 'the transfer answer does not carry the new code');
    const tries = [
      await getTicket(w.buyer.token, t.id),
      await getTicket(w.stranger.token, t.id),
      await transfer(w.buyer.token, t.id, freshEmail()),
      await transfer(w.stranger.token, t.id, w.stranger.email),
    ];
    for (const res of tries) {
      expectError(res, 404, 'not_found');
      assert.ok(!leaks(res, code), `the answer does not carry the new code: ${brief(res)}`);
    }
    for (const who of [w.buyer, w.stranger]) {
      const mine = await myTickets(who.token);
      assert.ok(!mine.some((x) => x.id === t.id), 'the ticket is not in their /api/me/tickets');
      assert.ok(!mine.some((x) => x.code === code), 'no ticket in their list has the new code');
    }
  });
});
