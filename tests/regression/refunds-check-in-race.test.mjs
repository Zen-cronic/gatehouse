// Refunds against the door: a refund and a check-in of the same ticket at
// the same instant. Exactly one wins. A ticket that was let in is never paid
// back, and a ticket that was paid back never lets anyone in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { refund, checkIn, getOrder, ledgerAll, paidOrderSetup } from '../helpers/refunds.mjs';

const PRICE = 1300;

test('a refund racing a check-in of the same ticket: one of them wins, and the ledger agrees', async () => {
  for (let round = 0; round < 12; round++) {
    const s = await paidOrderSetup({ quantity: 2, price_cents: PRICE });
    const ticket = s.tickets[0];
    const [refunded, admitted] = await Promise.all([
      refund(s.owner.token, s.org.id, s.order.id, [ticket.id]),
      checkIn(s.owner.token, s.org.id, s.event.id, ticket.code),
    ]);
    const refundWon = refunded.status === 201;
    const doorWon = admitted.status === 200;
    assert.ok(refundWon !== doorWon, `round ${round}: refund ${refunded.status}, check-in ${admitted.status}`);
    if (!refundWon) expectError(refunded, 409, 'ticket_checked_in');
    if (!doorWon) expectError(admitted, 409, 'ticket_void');

    const order = await getOrder(s.owner.token, s.order.id);
    const now = order.body.tickets.find((t) => t.id === ticket.id);
    assert.equal(now.status, refundWon ? 'void' : 'checked_in');
    assert.equal(order.body.order.status, refundWon ? 'partially_refunded' : 'paid');
    const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
    assert.equal(items.filter((e) => e.type === 'refund').length, refundWon ? 1 : 0);
    assert.equal(summary.refunded_cents, refundWon ? PRICE : 0);
    assert.equal(summary.gross_cents, 2 * PRICE);
  }
});
