// Regression (post-landing review): an address that cannot receive mail does
// not use up a transfer, and the door list never shows the previous holder's
// name next to the new holder's email.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq, expectError } from '../helpers/api.mjs';
import { registerUser, setupPublishedEvent, buyTickets } from '../helpers/fixtures.mjs';

function transfer(token, ticketId, toEmail) {
  return api('POST', `/api/tickets/${ticketId}/transfer`, { token, body: { to_email: toEmail } });
}

test('a malformed recipient address is 400 and does not count toward the three', async () => {
  const s = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const { tickets } = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 1);
  for (const bad of [
    `reader@bad/domain.example`,
    `<b>${uniq('x')}</b>@example.org`,
    `${uniq('x')}@-edge.example.org`,
    `${uniq('x')}@[127.0.0.1]`,
    `${uniq('x')}@example..org`,
    `a..${uniq('x')}@example.org`,
    `.${uniq('x')}@example.org`,
    `${uniq('x')}.@example.org`,
  ]) {
    expectError(await transfer(buyer.token, tickets[0].id, bad), 400, 'validation_error');
  }
  const read = await api('GET', `/api/tickets/${tickets[0].id}`, { token: buyer.token });
  assert.equal(read.status, 200);
  assert.equal(read.body.ticket.transfer_count, 0);
  // Ordinary forms still pass.
  const ok = await transfer(buyer.token, tickets[0].id, `Mira.O'Hanlon+gift-${uniq('x')}@Mail.Example-Host.org`);
  assert.equal(ok.status, 200);
});

test('after a transfer the holder name is empty: never the previous holder\'s, never an account name the sender did not give', async () => {
  const s = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser({ name: 'Ingeborg Valcourt' });
  const { tickets } = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 2);
  const friend = await registerUser({ name: 'Leopold Amankwah' });
  assert.equal((await transfer(buyer.token, tickets[0].id, friend.email)).status, 200);
  const stranger = `${uniq('nobody')}@example.org`;
  assert.equal((await transfer(buyer.token, tickets[1].id, stranger)).status, 200);

  const att = await api('GET', `/api/orgs/${s.org.id}/events/${s.event.id}/attendees`, { token: s.owner.token });
  const byId = new Map(att.body.items.map((x) => [x.id, x]));
  assert.equal(byId.get(tickets[0].id).holder_name, '');
  assert.equal(byId.get(tickets[1].id).holder_name, '');
  const search = await api('GET', `/api/orgs/${s.org.id}/events/${s.event.id}/attendees?q=Valcourt`, { token: s.owner.token });
  assert.equal(search.body.items.length, 0);
});
