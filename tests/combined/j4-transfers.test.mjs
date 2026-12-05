// Journey 4: transfers across the rest (Addendum B 4 with promo codes, fees,
// tax, check-in, refunds and the base order routes). A ticket bought with a
// code, a fee and tax is passed on; the old code stops at the door; the new
// holder gets in; a refund goes to the buyer for price paid plus tax; races
// against check-in and refund leave exactly one winner, 20 rounds each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, people, newOrg, newEvent, order, pay, getOrder, refund, checkIn, transfer, getTicket, mustPromo, walk, api, evPath,
  ledger, assertBalanced, expectErr, expectOk, taxOf, email, uniq,
} from '../helpers/combined.mjs';

const BPS = 1300;
const PRICE = 6000;
const FEE = 450;

async function world({ quantity = 60, max = 20 } = {}) {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Harrowgate Field House');
  const { event, tt: [ga] } = await newEvent(owner.token, org.id, {
    tax_rate_bps: BPS, types: [{ name: 'Arena Floor', price_cents: PRICE, fee_cents: FEE, quantity, max_per_order: max }],
  });
  return { owner, org, event, ga };
}

test('J4: a discounted ticket is passed on; only the new code gets in; the refund goes to the buyer for price paid plus tax', async () => {
  const w = await world();
  const code = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: `pass-${uniq('t').slice(-6)}`, discount_type: 'amount', discount_value: 1250 });
  const buyer = await person('buyer');
  const made = expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.ga.id, quantity: 2 }], { promo: code.code }), 201, 'order');
  const paid = expectOk(await pay(buyer.token, made.order.id), 200, 'pay');
  const pricePaid = PRICE - 1250;
  const tax = taxOf(pricePaid, FEE, BPS);
  const [door, back] = paid.tickets;
  const friend = await person('friend');
  const cousin = await person('cousin');

  // Addendum B 4, "A transfer sets holder_email to to_email, issues a new code, and adds 1 to the ticket's transfer_count.
  // The ticket keeps its id, its order, its seat and everything it cost."
  const moved = expectOk(await transfer(buyer.token, door.id, friend.email.toUpperCase()), 200, 'transfer');
  assert.equal(moved.ticket.id, door.id);
  assert.equal(moved.ticket.holder_email.toLowerCase(), friend.email);
  assert.equal(moved.ticket.transfer_count, 1);
  assert.equal(moved.ticket.order_id, made.order.id);
  assert.deepEqual([moved.ticket.price_paid_cents, moved.ticket.fee_cents, moved.ticket.tax_cents], [pricePaid, FEE, tax]);
  assert.equal(moved.ticket.code, undefined, 'B13: the caller is no longer the holder, so no code');

  const mine = expectOk(await getTicket(friend.token, door.id), 200, 'new holder reads the ticket').ticket;
  assert.ok(typeof mine.code === 'string' && mine.code !== door.code, 'a new code');
  // "Anyone else gets 404 on both routes, including the buyer once the ticket has been passed on."
  expectErr(await getTicket(buyer.token, door.id), 404, 'not_found', 'buyer reads a passed-on ticket');
  // "The old code stops working at once. Checking in with it returns 404"
  expectErr(await checkIn(w.owner.token, w.org.id, w.event.id, door.code), 404, 'not_found', 'old code at the door');
  const inside = expectOk(await checkIn(w.owner.token, w.org.id, w.event.id, mine.code), 200, 'new code at the door');
  assert.equal(inside.ticket.status, 'checked_in');
  // "A checked-in ticket returns 409 ticket_checked_in."
  expectErr(await transfer(friend.token, door.id, cousin.email), 409, 'ticket_checked_in', 'transfer after check-in');

  // Who sees the code: the buyer's order shows every ticket, without code for one someone else holds.
  const theirs = expectOk(await getOrder(buyer.token, made.order.id), 200).tickets;
  const shown = theirs.find((t) => t.id === door.id);
  assert.equal(shown.code, undefined);
  assert.equal(shown.holder_email.toLowerCase(), friend.email);
  assert.equal(typeof theirs.find((t) => t.id === back.id).code, 'string', 'the buyer still sees the code they hold');
  // "GET /api/orders/{orderId} and GET /api/me/orders still show the buyer every ticket of their order, but without code ... Their holder_email is shown."
  const listed = (await walk(buyer.token, '/api/me/orders')).items.find((x) => x.id === made.order.id);
  const inList = listed.tickets.find((x) => x.id === door.id);
  assert.equal(listed.tickets.length, 2, 'every ticket of the order');
  assert.deepEqual([inList.code, inList.holder_email.toLowerCase()], [undefined, friend.email]);
  // "The new holder sees the ticket in GET /api/me/tickets. The previous holder no longer does."
  assert.ok((await walk(friend.token, '/api/me/tickets')).items.some((t) => t.id === door.id));
  assert.ok(!(await walk(buyer.token, '/api/me/tickets')).items.some((t) => t.id === door.id));

  // Refunds of transferred tickets: "Refunds still go to the order's buyer ... becomes void for its new holder."
  expectOk(await transfer(buyer.token, back.id, cousin.email), 200, 'pass on the second ticket');
  const r = expectOk(await refund(w.owner.token, w.org.id, made.order.id, [back.id]), 201, 'refund transferred ticket');
  assert.equal(r.refund.amount_cents, pricePaid + tax, 'price paid plus tax, not the fee or the list price');
  assert.equal(r.order.user_id, buyer.user.id);
  const voided = expectOk(await getTicket(cousin.token, back.id), 200, 'cousin reads the refunded ticket').ticket;
  assert.deepEqual([voided.status, voided.refunded_cents], ['void', pricePaid + tax]);
  expectErr(await transfer(cousin.token, back.id, email('later')), 409, 'ticket_void', 'transfer a void ticket');
  const l = await ledger(w.owner.token, w.org.id);
  assert.deepEqual([l.summary.gross_cents, l.summary.refunded_cents], [2 * (pricePaid + FEE + tax), pricePaid + tax]);
  assertBalanced(l);
});

test('J4: transfer limits, the closing window and a cancelled event', async () => {
  const w = await world();
  const buyer = await person('buyer');
  const { tickets: [t, u] } = expectOk(await pay(buyer.token, expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.ga.id, quantity: 2 }]), 201).order.id), 200);
  // "A ticket can be transferred at most 3 times. The fourth attempt returns 409 transfer_limit_reached."
  const chain = [buyer, ...(await people(3, 'chain'))];
  for (let i = 0; i < 3; i += 1) {
    const res = expectOk(await transfer(chain[i].token, t.id, chain[i + 1].email), 200, `transfer ${i + 1}`);
    assert.equal(res.ticket.transfer_count, i + 1);
  }
  expectErr(await transfer(chain[3].token, t.id, email('fifth')), 409, 'transfer_limit_reached', 'fourth transfer');
  // "to_email must be a valid email, and different from the current holder's email, otherwise 400."
  expectErr(await transfer(buyer.token, u.id, buyer.email.toUpperCase()), 400, 'validation_error', 'to self');
  expectErr(await transfer(buyer.token, u.id, 'not-an-address'), 400, 'validation_error', 'bad address');

  // "Transfers are allowed only while the event is published and hasn't started. Otherwise 409 transfer_closed." (D17 lets the event move into the past)
  expectOk(await api('PATCH', evPath(w.org.id, w.event.id), {
    token: w.owner.token, body: { starts_at_local: '2020-01-10T19:00', ends_at_local: '2020-01-10T22:00' },
  }), 200, 'move the event into the past');
  expectErr(await transfer(buyer.token, u.id, email('late')), 409, 'transfer_closed', 'after the start');
  // B12: a ticket of a cancelled event answers ticket_void, because cancelling voided it.
  expectOk(await api('POST', `${evPath(w.org.id, w.event.id)}/cancel`, { token: w.owner.token }), 200, 'cancel');
  expectErr(await transfer(buyer.token, u.id, email('late')), 409, 'ticket_void', 'after cancellation');
});

test('J4: a transfer racing a check-in with the old code has exactly one winner, 20 rounds', async () => {
  const w = await world();
  const buyer = await person('buyer');
  const { tickets } = expectOk(await pay(buyer.token, expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.ga.id, quantity: 20 }]), 201).order.id), 200);
  const friend = await person('friend');
  for (const [i, t] of tickets.entries()) {
    const [tr, ci] = await Promise.all([transfer(buyer.token, t.id, friend.email), checkIn(w.owner.token, w.org.id, w.event.id, t.code)]);
    // Addendum B 4 Races, "either the ticket is checked in and the transfer gets 409 ticket_checked_in, or the ticket is transferred and the check-in gets 404."
    if (ci.status === 200) {
      expectErr(tr, 409, 'ticket_checked_in', `round ${i + 1}`);
    } else {
      expectErr(ci, 404, 'not_found', `round ${i + 1}`);
      assert.equal(tr.status, 200, `round ${i + 1}: the transfer won`);
      assert.equal(expectOk(await getTicket(friend.token, t.id), 200).ticket.status, 'valid');
    }
  }
});

test('J4: a transfer racing a refund has exactly one winner, 20 rounds', async () => {
  const w = await world();
  const buyer = await person('buyer');
  const { order: o, tickets } = expectOk(await pay(buyer.token, expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.ga.id, quantity: 20 }]), 201).order.id), 200);
  const friend = await person('friend');
  const tax = taxOf(PRICE, FEE, BPS);
  for (const [i, t] of tickets.entries()) {
    const [tr, rf] = await Promise.all([transfer(buyer.token, t.id, friend.email), refund(w.owner.token, w.org.id, o.id, [t.id])]);
    // "either the ticket is void and the transfer gets 409 ticket_void, or the ticket is transferred and then refunded."
    expectOk(rf, 201, `round ${i + 1}: the refund always goes through`);
    assert.equal(rf.body.refund.amount_cents, PRICE + tax);
    if (tr.status === 200) {
      const now = expectOk(await getTicket(friend.token, t.id), 200, `round ${i + 1}`).ticket;
      assert.equal(now.status, 'void', `round ${i + 1}: transferred, then refunded`);
    } else {
      expectErr(tr, 409, 'ticket_void', `round ${i + 1}`);
      expectErr(await getTicket(friend.token, t.id), 404, 'not_found', `round ${i + 1}: never reached the friend`);
    }
  }
  const final = expectOk(await getOrder(buyer.token, o.id), 200);
  assert.equal(final.order.status, 'refunded');
  const l = await ledger(w.owner.token, w.org.id);
  assert.equal(l.summary.refunded_cents, 20 * (PRICE + tax));
  assertBalanced(l);
});

test('J4: two transfers of one ticket at once: exactly one succeeds and the other is 404', async () => {
  const w = await world();
  const buyer = await person('buyer');
  const { tickets } = expectOk(await pay(buyer.token, expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.ga.id, quantity: 10 }]), 201).order.id), 200);
  for (const [i, t] of tickets.entries()) {
    const [a, b] = await Promise.all([transfer(buyer.token, t.id, email('left')), transfer(buyer.token, t.id, email('right'))]);
    const won = [a, b].filter((r) => r.status === 200);
    assert.equal(won.length, 1, `round ${i + 1}: one winner, got ${a.status} and ${b.status}`);
    expectErr([a, b].find((r) => r.status !== 200), 404, 'not_found', `round ${i + 1}`);
    const read = expectOk(await getOrder(buyer.token, tickets[0].order_id), 200).tickets.find((x) => x.id === t.id);
    assert.equal(read.transfer_count, 1);
  }
});
