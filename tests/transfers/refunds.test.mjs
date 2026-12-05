// Addendum B part 4, "Refunds of transferred tickets": the org refunds a
// transferred ticket through its order as before, the money is booked on the
// buyer's order, and the ticket becomes void for its new holder.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { cancelEvent } from '../helpers/door.mjs';
import { getOrder } from '../helpers/orders.mjs';
import { ledgerAll } from '../helpers/refunds.mjs';
import {
  brief, checkIn, freshEmail, getTicket, mustTransfer, myTickets, readTicket, refund, refused, transfer, transferWorld,
} from '../helpers/transfers.mjs';

const PRICE = 2500;

describe('refund of a transferred ticket', () => {
  let w;
  let friend;
  let ticket;
  let friendCode;
  let res;

  before(async () => {
    w = await transferWorld({ tickets: 3, price_cents: PRICE });
    [ticket] = w.tickets;
    friend = await registerUser({ name: 'Octavia Lindqvist' });
    await mustTransfer(w.buyer.token, ticket.id, friend.email);
    friendCode = (await readTicket(friend.token, ticket.id)).code;
    res = await refund(w.owner.token, w.org.id, w.order.id, [ticket.id]);
  });

  test('T22: the owner refunds it through the order as before: 201 {refund, order}', async () => {
    assert.ok(res.status === 201, brief(res));
    assert.deepEqual(Object.keys(res.body).sort(), ['order', 'refund']);
    assert.equal(res.body.refund.order_id, w.order.id);
    assert.deepEqual(res.body.refund.ticket_ids, [ticket.id]);
    assert.equal(res.body.refund.amount_cents, PRICE);
    assert.equal(res.body.order.id, w.order.id);
    assert.equal(res.body.order.status, 'partially_refunded');
    assert.equal(res.body.order.user_id, w.buyer.user.id, 'the order still belongs to its buyer');
  });

  test("T22: the money is booked on the buyer's order: one refund entry in the ledger", async () => {
    const { items, summary } = await ledgerAll(w.owner.token, w.org.id);
    const refunds = items.filter((e) => e.type === 'refund');
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].order_id, w.order.id);
    assert.equal(refunds[0].amount_cents, PRICE);
    assert.equal(summary.refunded_cents, PRICE);
    assert.equal(summary.gross_cents, 3 * PRICE);
    assert.equal(summary.net_cents, 2 * PRICE);
  });

  test('T22: the ticket becomes void for its new holder', async () => {
    const now = await readTicket(friend.token, ticket.id);
    assert.equal(now.status, 'void');
    assert.equal(now.holder_email, friend.email, 'the refund did not give the ticket back');
    assert.ok(now.transfer_count === 1, 'transfer_count is still 1');
    const listed = (await myTickets(friend.token)).find((t) => t.id === ticket.id);
    assert.ok(listed, 'the new holder still lists the ticket');
    assert.equal(listed.status, 'void');
  });

  test('T5: the new holder cannot transfer the void ticket: 409 ticket_void', async () => {
    refused(await transfer(friend.token, ticket.id, freshEmail()), 409, 'ticket_void');
    refused(await transfer(friend.token, ticket.id, w.buyer.email), 409, 'ticket_void');
    const now = await readTicket(friend.token, ticket.id);
    assert.ok(now.holder_email === friend.email && now.transfer_count === 1, 'nothing changed');
  });

  test('T4: the buyer still gets 404 on the ticket routes after the refund', async () => {
    expectError(await getTicket(w.buyer.token, ticket.id), 404, 'not_found');
    expectError(await transfer(w.buyer.token, ticket.id, freshEmail()), 404, 'not_found');
  });

  test('T17: the buyer sees the refund on their order, with the ticket void under its new holder', async () => {
    const order = await getOrder(w.buyer.token, w.order.id);
    assert.ok(order.status === 200, brief(order));
    assert.equal(order.body.order.status, 'partially_refunded');
    const seen = order.body.tickets.find((t) => t.id === ticket.id);
    assert.equal(seen.status, 'void');
    assert.equal(seen.holder_email, friend.email);
    assert.ok(!('code' in seen), 'the buyer is not shown the code of a ticket someone else holds');
    assert.deepEqual(order.body.tickets.filter((t) => t.status === 'valid').map((t) => t.id).sort(), w.tickets.slice(1).map((t) => t.id).sort());
  });

  test('neither code of the refunded ticket lets anyone in: the new one is 409 ticket_void, the old one 404', async () => {
    expectError(await checkIn(w.owner.token, w.org.id, w.event.id, friendCode), 409, 'ticket_void');
    expectError(await checkIn(w.owner.token, w.org.id, w.event.id, ticket.code), 404, 'not_found');
  });

  test('T22: refunding it again is refused as before: 409 already_refunded', async () => {
    expectError(await refund(w.owner.token, w.org.id, w.order.id, [ticket.id]), 409, 'already_refunded');
  });

  test('T22: who may refund is unchanged: the new holder and the buyer get 404, staff 403', async () => {
    const other = w.tickets[1];
    expectError(await refund(friend.token, w.org.id, w.order.id, [other.id]), 404, 'not_found');
    expectError(await refund(w.buyer.token, w.org.id, w.order.id, [other.id]), 404, 'not_found');
    expectError(await refund(w.staff.token, w.org.id, w.order.id, [other.id]), 403, 'forbidden');
  });
});

describe('refunds and transfers: other cases', () => {
  test('T22: an order refunded in full, part of it passed on, becomes refunded and pays back every ticket', async () => {
    const w = await transferWorld({ tickets: 3, price_cents: PRICE });
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, w.tickets[0].id, friend.email);
    await mustTransfer(w.buyer.token, w.tickets[1].id, freshEmail('nobody'));
    const res = await refund(w.owner.token, w.org.id, w.order.id, w.tickets.map((t) => t.id));
    assert.ok(res.status === 201, brief(res));
    assert.equal(res.body.refund.amount_cents, 3 * PRICE);
    assert.equal(res.body.order.status, 'refunded');
    assert.equal(res.body.order.user_id, w.buyer.user.id);
    assert.equal((await readTicket(friend.token, w.tickets[0].id)).status, 'void');
    assert.equal((await readTicket(w.buyer.token, w.tickets[2].id)).status, 'void');
    const { items } = await ledgerAll(w.owner.token, w.org.id);
    assert.deepEqual(items.filter((e) => e.type === 'refund').map((e) => [e.order_id, e.amount_cents]), [[w.order.id, 3 * PRICE]]);
  });

  test('T22: a transferred ticket that was checked in is not refunded, as before: 409 ticket_checked_in', async () => {
    const w = await transferWorld({ tickets: 2, price_cents: PRICE });
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, w.tickets[0].id, friend.email);
    const { code } = await readTicket(friend.token, w.tickets[0].id);
    const door = await checkIn(w.staff.token, w.org.id, w.event.id, code);
    assert.ok(door.status === 200, brief(door));
    expectError(await refund(w.owner.token, w.org.id, w.order.id, [w.tickets[0].id, w.tickets[1].id]), 409, 'ticket_checked_in');
    assert.equal((await readTicket(w.buyer.token, w.tickets[1].id)).status, 'valid', 'nothing was refunded');
    assert.equal((await readTicket(friend.token, w.tickets[0].id)).status, 'checked_in');
  });

  test('T22: cancelling the event refunds the order of a transferred ticket and voids it for its new holder', async () => {
    const w = await transferWorld({ tickets: 2, price_cents: PRICE });
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, w.tickets[0].id, friend.email);
    const cancelled = await cancelEvent(w.owner.token, w.org.id, w.event.id);
    assert.ok(cancelled.status === 200, brief(cancelled));
    const now = await readTicket(friend.token, w.tickets[0].id);
    assert.equal(now.status, 'void');
    assert.equal(now.holder_email, friend.email);
    const order = await getOrder(w.buyer.token, w.order.id);
    assert.ok(order.status === 200, brief(order));
    assert.equal(order.body.order.status, 'refunded');
    const { items, summary } = await ledgerAll(w.owner.token, w.org.id);
    assert.deepEqual(items.filter((e) => e.type === 'refund').map((e) => [e.order_id, e.amount_cents]), [[w.order.id, 2 * PRICE]]);
    assert.equal(summary.net_cents, 0);
  });
});
