// Addendum B part 4: what a transfer does. The holder changes, the code is new,
// the count goes up by one, and the id, the order, the ticket type and every
// amount stay as they were.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { codeBits, getOrder } from '../helpers/orders.mjs';
import {
  attendeeOf, brief, differentCode, fixedPart, freshEmail, getTicket, hasCode, leaks, mustTransfer, myTickets, readTicket, sameCode,
  transfer, transferWorld,
} from '../helpers/transfers.mjs';

describe('a ticket transfer', () => {
  let w;

  before(async () => {
    w = await transferWorld({ tickets: 10 });
  });

  const orgView = (ticketId) => attendeeOf(w.owner.token, w.org.id, w.event.id, ticketId);

  test('T11: 200 {ticket}: holder_email becomes to_email and transfer_count goes from 0 to 1', async () => {
    const t = w.tickets[0];
    const to = freshEmail();
    const res = await transfer(w.buyer.token, t.id, to);
    assert.ok(res.status === 200, brief(res));
    assert.deepEqual(Object.keys(res.body), ['ticket']);
    const ticket = res.body.ticket;
    assert.equal(ticket.id, t.id);
    assert.equal(ticket.holder_email, to);
    assert.ok(ticket.transfer_count === 1, 'transfer_count is 1 after the first transfer');
    assert.equal(ticket.status, 'valid');
    assert.equal(ticket.checked_in_at, null);
  });

  test('T12: the ticket keeps its id, its order, its ticket type and every amount', async () => {
    const t = w.tickets[1];
    const friend = await registerUser();
    const beforeIt = await readTicket(w.buyer.token, t.id);
    const amounts = Object.keys(beforeIt).filter((k) => k.endsWith('_cents'));
    assert.ok(amounts.includes('price_cents'), 'the ticket shows what it cost');
    const answered = await mustTransfer(w.buyer.token, t.id, friend.email);
    assert.deepEqual(fixedPart(answered), fixedPart(beforeIt), 'the transfer answer');
    const afterIt = await readTicket(friend.token, t.id);
    assert.deepEqual(fixedPart(afterIt), fixedPart(beforeIt), 'the ticket as its new holder reads it');
    assert.equal(afterIt.order_id, w.order.id);
    assert.equal(afterIt.ticket_type_id, w.ticketType.id);
    assert.equal(afterIt.event_id, w.event.id);
    assert.equal(afterIt.price_cents, 2500);
    const org = await orgView(t.id);
    assert.deepEqual(fixedPart(org), fixedPart(beforeIt), 'the ticket as the org lists it');
  });

  test('T11: a transfer issues a new code with at least 128 bits', async () => {
    const t = w.tickets[2];
    const friend = await registerUser();
    const old = (await orgView(t.id)).code;
    sameCode(old, t.code, 'the org lists the code the order issued');
    await mustTransfer(w.buyer.token, t.id, friend.email);
    const now = await readTicket(friend.token, t.id);
    assert.ok(hasCode(now), 'the new holder reads a code');
    differentCode(now.code, old, 'the code after the transfer is not the old one');
    assert.ok(codeBits(now.code) >= 128, 'the new code carries at least 128 bits');
    sameCode((await orgView(t.id)).code, now.code, 'the org lists the new code');
  });

  test('T16: the answer to the previous holder does not carry the new code', async () => {
    const t = w.tickets[3];
    const friend = await registerUser();
    const res = await transfer(w.buyer.token, t.id, friend.email);
    assert.ok(res.status === 200, brief(res));
    const now = await readTicket(friend.token, t.id);
    assert.ok(!leaks(res, now.code), 'the transfer answer does not hold the code that now lets the new holder in');
  });

  test('T9: the recipient needs no account', async () => {
    const t = w.tickets[4];
    const to = freshEmail('nobody');
    const ticket = await mustTransfer(w.buyer.token, t.id, to);
    assert.equal(ticket.holder_email, to);
    assert.ok(ticket.transfer_count === 1, 'transfer_count is 1');
    const org = await orgView(t.id);
    assert.equal(org.holder_email, to);
    expectError(await getTicket(w.buyer.token, t.id), 404, 'not_found');
  });

  test('T9 T14 B6: a recipient who registers later sees the ticket in /api/me/tickets, reads it and passes it on', async () => {
    const t = w.tickets[5];
    const to = freshEmail('later');
    await mustTransfer(w.buyer.token, t.id, to);
    const late = await registerUser({ email: to, name: 'Wilhelmina Oyelaran' });
    const mine = await myTickets(late.token);
    assert.deepEqual(mine.map((x) => x.id), [t.id], 'the ticket is the only one in their list');
    assert.equal(mine[0].holder_email, to);
    assert.ok(mine[0].transfer_count === 1, 'the list shows transfer_count 1');
    const read = await readTicket(late.token, t.id);
    assert.equal(read.holder_email, to);
    sameCode(mine[0].code, read.code, 'the list and the read show the same code');
    const next = await registerUser();
    const moved = await mustTransfer(late.token, t.id, next.email);
    assert.equal(moved.holder_email, next.email);
    assert.ok(moved.transfer_count === 2, 'the second transfer makes transfer_count 2');
    const again = await readTicket(next.token, t.id);
    differentCode(again.code, read.code, 'the second transfer issued another code');
    differentCode(again.code, t.code, 'and it is not the first code either');
    expectError(await getTicket(late.token, t.id), 404, 'not_found');
    assert.ok(!(await myTickets(late.token)).some((x) => x.id === t.id), 'the middle holder no longer lists it');
  });

  test('T14: a recipient who already has an account sees the ticket at once; the previous holder no longer does', async () => {
    const t = w.tickets[6];
    const friend = await registerUser();
    assert.ok((await myTickets(friend.token)).length === 0, 'the friend starts with no tickets');
    assert.ok((await myTickets(w.buyer.token)).some((x) => x.id === t.id), 'the buyer lists the ticket before the transfer');
    await mustTransfer(w.buyer.token, t.id, friend.email);
    const theirs = await myTickets(friend.token);
    assert.deepEqual(theirs.map((x) => x.id), [t.id]);
    assert.equal(theirs[0].holder_email, friend.email);
    assert.ok(hasCode(theirs[0]), 'the new holder sees the code in their list');
    const mine = await myTickets(w.buyer.token);
    assert.ok(!mine.some((x) => x.id === t.id), 'the previous holder no longer lists the ticket');
    assert.ok(mine.some((x) => x.id === w.tickets[9].id), 'the previous holder still lists a ticket they kept');
    assert.ok(mine.every((x) => x.holder_email === w.buyer.email), 'every ticket in the list is held by the caller');
    expectError(await getTicket(w.buyer.token, t.id), 404, 'not_found');
    expectError(await transfer(w.buyer.token, t.id, freshEmail()), 404, 'not_found');
  });

  test('a ticket can go back to an earlier holder, as one more transfer', async () => {
    const t = w.tickets[7];
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, t.id, friend.email);
    const back = await mustTransfer(friend.token, t.id, w.buyer.email);
    assert.equal(back.holder_email, w.buyer.email);
    assert.ok(back.transfer_count === 2, 'going back counts as the second transfer');
    const now = await readTicket(w.buyer.token, t.id);
    differentCode(now.code, t.code, 'the first code did not come back');
    assert.ok((await myTickets(w.buyer.token)).some((x) => x.id === t.id), 'the buyer lists it again');
    expectError(await getTicket(friend.token, t.id), 404, 'not_found');
  });

  test('T12: a transfer leaves the order and its other tickets as they were', async () => {
    const kept = w.tickets[9];
    await mustTransfer(w.buyer.token, w.tickets[8].id, freshEmail());
    const res = await getOrder(w.buyer.token, w.order.id);
    assert.ok(res.status === 200, brief(res));
    assert.equal(res.body.order.user_id, w.buyer.user.id, 'the order still belongs to its buyer');
    assert.equal(res.body.order.status, 'paid');
    assert.equal(res.body.order.total_cents, w.order.total_cents);
    assert.deepEqual(res.body.tickets.map((x) => x.id).sort(), w.tickets.map((x) => x.id).sort(), 'the order still lists every ticket');
    const still = await readTicket(w.buyer.token, kept.id);
    assert.equal(still.holder_email, w.buyer.email);
    assert.ok(still.transfer_count === 0, 'a ticket that was not passed on has transfer_count 0');
    sameCode(still.code, kept.code, 'its code did not change');
  });
});
