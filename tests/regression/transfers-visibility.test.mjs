// Regression: who can read a ticket and who sees its code after a transfer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq, expectError } from '../helpers/api.mjs';
import { registerUser, addMember, setupPublishedEvent, buyTickets } from '../helpers/fixtures.mjs';
import { checkIn } from '../helpers/refunds.mjs';

function transfer(token, ticketId, toEmail) {
  return api('POST', `/api/tickets/${ticketId}/transfer`, { token, body: { to_email: toEmail } });
}

test('after a transfer only the new holder and the org see the code', async () => {
  const s = await setupPublishedEvent({ quantity: 10 });
  const buyer = await registerUser();
  const staff = await registerUser();
  await addMember(s.owner.token, s.org.id, staff.email, 'staff');
  const { order, tickets } = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 2);
  const [moved, kept] = tickets;
  assert.equal(moved.transfer_count, 0);

  const before = await api('GET', `/api/tickets/${moved.id}`, { token: buyer.token });
  assert.equal(before.status, 200);
  assert.ok(before.body.ticket.code === moved.code, 'the holder reads the code');

  // The org's owner is not the holder.
  expectError(await api('GET', `/api/tickets/${moved.id}`, { token: s.owner.token }), 404, 'not_found');
  expectError(await transfer(s.owner.token, moved.id, `${uniq('x')}@example.org`), 404, 'not_found');

  const recipient = await registerUser();
  // Upper case in the request; stored lower-cased.
  const tr = await transfer(buyer.token, moved.id, recipient.email.toUpperCase());
  assert.equal(tr.status, 200);
  const t = tr.body.ticket;
  assert.equal(t.id, moved.id);
  assert.equal(t.order_id, order.id);
  assert.equal(t.holder_email, recipient.email);
  assert.equal(t.transfer_count, 1);
  assert.equal(t.price_cents, moved.price_cents);
  assert.equal('code' in t, false, 'the previous holder is not shown the new code');
  const newCode = (await api('GET', `/api/tickets/${moved.id}`, { token: recipient.token })).body.ticket.code;
  assert.ok(newCode !== moved.code, 'a new code was issued');

  // The buyer lost it; the recipient has it.
  expectError(await api('GET', `/api/tickets/${moved.id}`, { token: buyer.token }), 404, 'not_found');
  const mine = await api('GET', '/api/me/tickets', { token: recipient.token });
  assert.deepEqual(mine.body.items.map((x) => x.id), [moved.id]);
  assert.ok(mine.body.items[0].code === newCode, 'the new holder sees the new code');
  const buyerList = await api('GET', '/api/me/tickets', { token: buyer.token });
  assert.deepEqual(buyerList.body.items.map((x) => x.id), [kept.id]);

  // The buyer's order view: both tickets, no code on the one passed on.
  const asBuyer = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  const byId = new Map(asBuyer.body.tickets.map((x) => [x.id, x]));
  assert.equal(byId.get(moved.id).holder_email, recipient.email);
  assert.equal('code' in byId.get(moved.id), false);
  assert.ok(byId.get(kept.id).code === kept.code, 'the buyer still sees the code of a ticket they hold');

  // Owner and staff see the new code.
  for (const token of [s.owner.token, staff.token]) {
    const view = await api('GET', `/api/orders/${order.id}`, { token });
    assert.ok(view.body.tickets.find((x) => x.id === moved.id).code === newCode, 'the org sees the new code');
  }

  // Attendees show the current holder.
  const att = await api('GET', `/api/orgs/${s.org.id}/events/${s.event.id}/attendees`, { token: s.owner.token });
  assert.equal(att.body.items.find((x) => x.id === moved.id).holder_email, recipient.email);

  // Old code dead, new code admits.
  expectError(await checkIn(s.owner.token, s.org.id, s.event.id, moved.code), 404, 'not_found');
  const ok = await checkIn(s.owner.token, s.org.id, s.event.id, newCode);
  assert.equal(ok.status, 200);
  expectError(await transfer(recipient.token, moved.id, buyer.email), 409, 'ticket_checked_in');
});

test('to_email must differ from the holder in any letter case, and be an email', async () => {
  const s = await setupPublishedEvent({ quantity: 10 });
  const buyer = await registerUser();
  const { tickets } = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 1);
  expectError(await transfer(buyer.token, tickets[0].id, buyer.email.toUpperCase()), 400, 'validation_error');
  expectError(await transfer(buyer.token, tickets[0].id, 'not-an-email'), 400, 'validation_error');
  expectError(await transfer(buyer.token, tickets[0].id, 'a@example.org\r\nBcc: b@example.org'), 400, 'validation_error');
  const extra = await api('POST', `/api/tickets/${tickets[0].id}/transfer`, {
    token: buyer.token,
    body: { to_email: `${uniq('x')}@example.org`, transfer_count: 0, code: 'abc' },
  });
  expectError(extra, 400, 'validation_error');
});
