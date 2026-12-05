// Regression: a transfer racing a check-in with the old code, a refund, or
// another transfer of the same ticket. Exactly one action wins every round,
// and a ticket never ends void or checked in with a code that still works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq } from '../helpers/api.mjs';
import { registerUser, setupPublishedEvent, buyTickets } from '../helpers/fixtures.mjs';
import { refund, checkIn } from '../helpers/refunds.mjs';

const ROUNDS = 10;

function transfer(token, ticketId, toEmail) {
  return api('POST', `/api/tickets/${ticketId}/transfer`, { token, body: { to_email: toEmail } });
}

async function setup() {
  const s = await setupPublishedEvent({ quantity: 100, max_per_order: 20 });
  const buyer = await registerUser();
  return { ...s, buyer };
}

test('transfer and check-in with the old code: exactly one wins, 10 rounds', async () => {
  const s = await setup();
  for (let round = 0; round < ROUNDS; round++) {
    const { tickets } = await buyTickets(s.buyer.token, s.event.id, s.ticketType.id, 1);
    const [t] = tickets;
    const [tr, ci] = await Promise.all([
      transfer(s.buyer.token, t.id, `${uniq('rcv')}@example.org`),
      checkIn(s.owner.token, s.org.id, s.event.id, t.code),
    ]);
    if (tr.status === 200) {
      assert.equal(ci.status, 404, `round ${round}: check-in after the transfer`);
      assert.equal('code' in tr.body.ticket, false);
      assert.equal(tr.body.ticket.status, 'valid');
    } else {
      assert.equal(ci.status, 200, `round ${round}: check-in won`);
      assert.equal(tr.status, 409);
      assert.equal(tr.body.error.code, 'ticket_checked_in');
    }
    // The old code is dead whichever way it went.
    const again = await checkIn(s.owner.token, s.org.id, s.event.id, t.code);
    assert.ok(again.status === 404 || again.body?.error?.code === 'already_checked_in');
  }
});

test('transfer and refund: exactly one order of events, 10 rounds', async () => {
  const s = await setup();
  for (let round = 0; round < ROUNDS; round++) {
    const { order, tickets } = await buyTickets(s.buyer.token, s.event.id, s.ticketType.id, 1);
    const [t] = tickets;
    const to = `${uniq('rcv')}@example.org`;
    const [tr, rf] = await Promise.all([
      transfer(s.buyer.token, t.id, to),
      refund(s.owner.token, s.org.id, order.id, [t.id]),
    ]);
    assert.equal(rf.status, 201, `round ${round}: the refund always goes through`);
    if (tr.status !== 200) {
      assert.equal(tr.status, 409);
      assert.equal(tr.body.error.code, 'ticket_void');
    }
    const view = await api('GET', `/api/orders/${order.id}`, { token: s.owner.token });
    const row = view.body.tickets[0];
    assert.equal(row.status, 'void');
    assert.equal(row.holder_email, tr.status === 200 ? to : s.buyer.email);
    assert.equal(row.transfer_count, tr.status === 200 ? 1 : 0);
    // A void ticket's code, old or new, admits nobody.
    const ci = await checkIn(s.owner.token, s.org.id, s.event.id, row.code);
    assert.equal(ci.status, 409);
    assert.equal(ci.body.error.code, 'ticket_void');
  }
});

test('ten transfers of one ticket at once: exactly one 200, the rest 404, 10 rounds', async () => {
  const s = await setup();
  for (let round = 0; round < ROUNDS; round++) {
    const { tickets } = await buyTickets(s.buyer.token, s.event.id, s.ticketType.id, 1);
    const [t] = tickets;
    const results = await Promise.all(
      Array.from({ length: 10 }, () => transfer(s.buyer.token, t.id, `${uniq('rcv')}@example.org`)),
    );
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, ...Array(9).fill(404)], `round ${round}`);
    const winner = results.find((r) => r.status === 200).body.ticket;
    assert.equal(winner.transfer_count, 1);
  }
});

test('the limit of 3 cannot be passed by racing holders', async () => {
  const s = await setup();
  const { tickets } = await buyTickets(s.buyer.token, s.event.id, s.ticketType.id, 1);
  let holder = s.buyer;
  for (let i = 0; i < 3; i++) {
    const next = await registerUser();
    const r = await transfer(holder.token, tickets[0].id, next.email);
    assert.equal(r.status, 200);
    holder = next;
  }
  const results = await Promise.all(
    Array.from({ length: 5 }, () => transfer(holder.token, tickets[0].id, `${uniq('rcv')}@example.org`)),
  );
  for (const r of results) {
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'transfer_limit_reached');
  }
  const read = await api('GET', `/api/tickets/${tickets[0].id}`, { token: holder.token });
  assert.equal(read.body.ticket.transfer_count, 3);
});
