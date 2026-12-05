// Addendum B part 4, "Races": a transfer at the same moment as a check-in, a
// refund or another transfer of the same ticket. Exactly one action wins and
// the other fails as if the first had already happened. Ten rounds each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { ledgerAll } from '../helpers/refunds.mjs';
import {
  attendeeOf, brief, checkIn, differentCode, freshEmail, getTicket, readTicket, refund, refused, sameCode, transfer, transferWorld,
} from '../helpers/transfers.mjs';

const ROUNDS = 10;
const PRICE = 2500;

// The hop of each chain that the refund is sent with. The hops before it always
// succeed, so the ten chains make at least twelve transfers.
const REFUND_AT = [1, 2, 1, 2, 0, 1, 2, 1, 2, 0];

// Starts both calls in the same tick; which one is sent first alternates.
async function atOnce(round, first, second) {
  if (round % 2 === 0) return Promise.all([first(), second()]);
  const [b, a] = await Promise.all([second(), first()]);
  return [a, b];
}

const people = (n) => Promise.all(Array.from({ length: n }, () => registerUser()));

test('T19: a transfer racing a check-in with the old code: exactly one wins', async () => {
  const w = await transferWorld({ tickets: ROUNDS });
  const friends = await people(ROUNDS);
  const wins = { transfer: 0, door: 0 };
  for (let round = 0; round < ROUNDS; round += 1) {
    const t = w.tickets[round];
    const friend = friends[round];
    const [moved, door] = await atOnce(
      round,
      () => transfer(w.buyer.token, t.id, friend.email),
      () => checkIn(w.owner.token, w.org.id, w.event.id, t.code),
    );
    const transferWon = moved.status === 200;
    const doorWon = door.status === 200;
    assert.ok(transferWon !== doorWon, `round ${round}: exactly one wins; transfer ${brief(moved)}, check-in ${brief(door)}`);
    const org = await attendeeOf(w.owner.token, w.org.id, w.event.id, t.id);
    if (doorWon) {
      wins.door += 1;
      refused(moved, 409, 'ticket_checked_in');
      const now = await readTicket(w.buyer.token, t.id);
      assert.ok(now.status === 'checked_in' && now.holder_email === w.buyer.email && now.transfer_count === 0, `round ${round}: checked in, not transferred`);
      sameCode(now.code, t.code, `round ${round}: the code did not change`);
      assert.ok(org.status === 'checked_in' && org.holder_email === w.buyer.email, `round ${round}: the org sees the buyer checked in`);
      expectError(await getTicket(friend.token, t.id), 404, 'not_found');
    } else {
      wins.transfer += 1;
      expectError(door, 404, 'not_found');
      const now = await readTicket(friend.token, t.id);
      assert.ok(now.status === 'valid' && now.checked_in_at === null, `round ${round}: transferred, not checked in`);
      assert.ok(now.holder_email === friend.email && now.transfer_count === 1, `round ${round}: the friend holds it after one transfer`);
      differentCode(now.code, t.code, `round ${round}: the code is new`);
      assert.ok(org.status === 'valid' && org.holder_email === friend.email, `round ${round}: the org sees the friend, not checked in`);
      expectError(await getTicket(w.buyer.token, t.id), 404, 'not_found');
      expectError(await checkIn(w.owner.token, w.org.id, w.event.id, t.code), 404, 'not_found');
      const let_in = await checkIn(w.owner.token, w.org.id, w.event.id, now.code);
      assert.ok(let_in.status === 200, `round ${round}: the new code checks in: ${brief(let_in)}`);
    }
  }
  assert.equal(wins.transfer + wins.door, ROUNDS);
});

test('T20: a transfer racing a refund: void and the transfer is 409 ticket_void, or transferred and then refunded', async () => {
  const w = await transferWorld({ tickets: ROUNDS, price_cents: PRICE });
  const friends = await people(ROUNDS);
  for (let round = 0; round < ROUNDS; round += 1) {
    const t = w.tickets[round];
    const friend = friends[round];
    const [moved, refunded] = await atOnce(
      round,
      () => transfer(w.buyer.token, t.id, friend.email),
      () => refund(w.owner.token, w.org.id, w.order.id, [t.id]),
    );
    assert.ok(refunded.status === 201, `round ${round}: the refund goes through either way: ${brief(refunded)}`);
    assert.ok(refunded.body.refund.amount_cents === PRICE, `round ${round}: the refund pays the ticket back once`);
    const org = await attendeeOf(w.owner.token, w.org.id, w.event.id, t.id);
    assert.ok(org.status === 'void', `round ${round}: the ticket is void`);
    if (moved.status === 200) {
      const now = await readTicket(friend.token, t.id);
      assert.ok(now.status === 'void' && now.holder_email === friend.email && now.transfer_count === 1, `round ${round}: transferred, then refunded`);
      assert.ok(org.holder_email === friend.email, `round ${round}: the org sees the friend as holder`);
      expectError(await getTicket(w.buyer.token, t.id), 404, 'not_found');
      expectError(await checkIn(w.owner.token, w.org.id, w.event.id, t.code), 404, 'not_found');
      refused(await transfer(friend.token, t.id, freshEmail()), 409, 'ticket_void');
    } else {
      refused(moved, 409, 'ticket_void');
      const now = await readTicket(w.buyer.token, t.id);
      assert.ok(now.status === 'void' && now.holder_email === w.buyer.email && now.transfer_count === 0, `round ${round}: refunded, never transferred`);
      assert.ok(org.holder_email === w.buyer.email, `round ${round}: the org sees the buyer as holder`);
      expectError(await getTicket(friend.token, t.id), 404, 'not_found');
    }
    const door = await checkIn(w.owner.token, w.org.id, w.event.id, org.code);
    expectError(door, 409, 'ticket_void');
  }
  const { items, summary } = await ledgerAll(w.owner.token, w.org.id);
  const refunds = items.filter((e) => e.type === 'refund');
  assert.equal(refunds.length, ROUNDS, 'one refund entry per round');
  assert.ok(refunds.every((e) => e.order_id === w.order.id && e.amount_cents === PRICE), "every refund is booked on the buyer's order");
  assert.equal(summary.gross_cents, ROUNDS * PRICE);
  assert.equal(summary.refunded_cents, ROUNDS * PRICE);
  assert.equal(summary.net_cents, 0);
});

test('T21: two transfers of the same ticket at once: exactly one 200, the other 404', async () => {
  const w = await transferWorld({ tickets: ROUNDS });
  for (let round = 0; round < ROUNDS; round += 1) {
    const t = w.tickets[round];
    const targets = [freshEmail('left'), freshEmail('right')];
    const [a, b] = await atOnce(
      round,
      () => transfer(w.buyer.token, t.id, targets[0]),
      () => transfer(w.buyer.token, t.id, targets[1]),
    );
    const won = [a, b].filter((r) => r.status === 200);
    assert.ok(won.length === 1, `round ${round}: exactly one transfer succeeds; got ${brief(a)} and ${brief(b)}`);
    const lost = a.status === 200 ? b : a;
    expectError(lost, 404, 'not_found');
    const winner = targets[a.status === 200 ? 0 : 1];
    assert.ok(won[0].body.ticket.holder_email === winner && won[0].body.ticket.transfer_count === 1, `round ${round}: the answer names the winner`);
    const org = await attendeeOf(w.owner.token, w.org.id, w.event.id, t.id);
    assert.ok(org.holder_email === winner, `round ${round}: the org sees the winner as holder`);
    assert.ok(org.transfer_count === 1, `round ${round}: the ticket was transferred once, not twice`);
    assert.ok(org.status === 'valid', `round ${round}: the ticket is still valid`);
    expectError(await getTicket(w.buyer.token, t.id), 404, 'not_found');
    expectError(await checkIn(w.owner.token, w.org.id, w.event.id, t.code), 404, 'not_found');
  }
});

test('T21: eight transfers of the same ticket at once: one 200 and seven 404', async () => {
  const w = await transferWorld({ tickets: 1 });
  const [t] = w.tickets;
  const targets = Array.from({ length: 8 }, () => freshEmail('many'));
  const answers = await Promise.all(targets.map((to) => transfer(w.buyer.token, t.id, to)));
  const won = answers.filter((r) => r.status === 200);
  assert.ok(won.length === 1, `exactly one of eight succeeds; statuses ${answers.map((r) => r.status).join(' ')}`);
  for (const r of answers.filter((x) => x.status !== 200)) expectError(r, 404, 'not_found');
  const org = await attendeeOf(w.owner.token, w.org.id, w.event.id, t.id);
  assert.ok(org.holder_email === targets[answers.indexOf(won[0])], 'the org sees the winner as holder');
  assert.ok(org.transfer_count === 1, 'the ticket was transferred once');
});

test('T20 T13: a chain of transfers racing a refund never leaves a void ticket with a code that works', async () => {
  const w = await transferWorld({ tickets: ROUNDS, price_cents: PRICE });
  let transfers = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const t = w.tickets[round];
    const chain = [w.buyer, ...(await people(3))];
    const codes = [t.code];
    const refundAt = REFUND_AT[round];
    let refunding;
    let holder = 0;
    for (let hop = 0; hop < 3; hop += 1) {
      const moving = transfer(chain[hop].token, t.id, chain[hop + 1].email);
      if (hop === refundAt) refunding = refund(w.owner.token, w.org.id, w.order.id, [t.id]);
      const moved = await moving;
      if (moved.status !== 200) {
        refused(moved, 409, 'ticket_void');
        break;
      }
      transfers += 1;
      holder = hop + 1;
      const read = await readTicket(chain[holder].token, t.id);
      codes.push(read.code);
    }
    const refunded = await (refunding ?? refund(w.owner.token, w.org.id, w.order.id, [t.id]));
    assert.ok(refunded.status === 201, `round ${round}: the refund goes through: ${brief(refunded)}`);

    const now = await readTicket(chain[holder].token, t.id);
    assert.ok(now.status === 'void', `round ${round}: the ticket is void for its last holder`);
    assert.ok(now.transfer_count === holder, `round ${round}: transfer_count is the number of transfers that succeeded`);
    refused(await transfer(chain[holder].token, t.id, freshEmail()), 409, 'ticket_void');
    const org = await attendeeOf(w.owner.token, w.org.id, w.event.id, t.id);
    assert.ok(org.status === 'void' && org.holder_email === chain[holder].email, `round ${round}: the org sees the last holder and a void ticket`);
    codes.push(org.code);
    for (const code of codes) {
      const door = await checkIn(w.owner.token, w.org.id, w.event.id, code);
      assert.ok(door.status !== 200, `round ${round}: a code of a void ticket checked in`);
      assert.ok(
        (door.status === 404 && door.body?.error?.code === 'not_found') || (door.status === 409 && door.body?.error?.code === 'ticket_void'),
        `round ${round}: a code of a void ticket is 404 or 409 ticket_void, got ${brief(door)}`,
      );
    }
    expectError(await checkIn(w.owner.token, w.org.id, w.event.id, org.code), 409, 'ticket_void');
    for (let i = 0; i < chain.length; i += 1) {
      if (i !== holder) expectError(await getTicket(chain[i].token, t.id), 404, 'not_found');
    }
  }
  assert.ok(transfers >= ROUNDS, `the chains made at least ten transfers (${transfers})`);
  const { summary } = await ledgerAll(w.owner.token, w.org.id);
  assert.equal(summary.refunded_cents, ROUNDS * PRICE, 'each ticket was paid back exactly once');
});
