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

test('a recipient address registration would refuse is 400 and does not count toward the three', async () => {
  const s = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const { tickets } = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 1);
  for (const bad of ['not-an-email', `${uniq('x')} y@example.org`, `${uniq('x')}@localhost`, `${uniq('x')}@example.org `, `zoë-${uniq('x')}@example.org`]) {
    const reg = await api('POST', '/api/auth/register', { body: { email: bad, password: `pw-${uniq('p')}-long-enough`, name: 'Odile Branković' } });
    assert.equal(reg.status, 400, 'registration refuses it too');
    expectError(await transfer(buyer.token, tickets[0].id, bad), 400, 'validation_error');
  }
  const read = await api('GET', `/api/tickets/${tickets[0].id}`, { token: buyer.token });
  assert.equal(read.body.ticket.transfer_count, 0);
  // Upper case is the same address, stored the way registration stores it.
  const to = `Mira.OHanlon+${uniq('x')}@Example.ORG`;
  const ok = await transfer(buyer.token, tickets[0].id, to);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ticket.holder_email, to.toLowerCase());
});

test('after a transfer the holder name is empty: never the previous holder\'s, never an account name the sender did not give', async () => {
  const s = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser({ name: 'Ingeborg Valcourt' });
  const { order, tickets } = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 3);
  const friend = await registerUser({ name: 'Leopold Amankwah' });
  assert.equal((await transfer(buyer.token, tickets[0].id, friend.email)).status, 200);
  const stranger = `${uniq('nobody')}@example.org`;
  assert.equal((await transfer(buyer.token, tickets[1].id, stranger)).status, 200);

  const att = await api('GET', `/api/orgs/${s.org.id}/events/${s.event.id}/attendees`, { token: s.owner.token });
  const byId = new Map(att.body.items.map((x) => [x.id, x]));
  assert.equal(byId.get(tickets[0].id).holder_name, '');
  assert.equal(byId.get(tickets[1].id).holder_name, '');
  const search = await api('GET', `/api/orgs/${s.org.id}/events/${s.event.id}/attendees?q=Valcourt`, { token: s.owner.token });
  assert.deepEqual(search.body.items.map((x) => x.id), [tickets[2].id], 'only the ticket never passed on matches the old name');
  assert.equal(byId.get(tickets[2].id).holder_name, 'Ingeborg Valcourt', 'a ticket never transferred keeps its name');

  // The CSV export: empty name on both passed-on tickets.
  const csv = await api('GET', `/api/orgs/${s.org.id}/events/${s.event.id}/attendees.csv`, { token: s.owner.token });
  assert.equal(csv.status, 200);
  const lines = csv.text.trim().split(/\r?\n/);
  for (const t of tickets.slice(0, 2)) {
    const line = lines.find((l) => l.startsWith(t.id));
    assert.ok(line && !line.includes('Valcourt') && !line.includes('Amankwah'), 'no old or account name in the export');
  }
  assert.ok(lines.find((l) => l.startsWith(tickets[2].id)).includes('Ingeborg Valcourt'));

  // The buyer's order views: holder_email shown, no name of the new holder.
  const detail = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  const list = await api('GET', '/api/me/orders?limit=100', { token: buyer.token });
  const listed = list.body.items.find((o) => o.id === order.id).tickets;
  for (const view of [detail.body.tickets, listed]) {
    const passed = view.find((x) => x.id === tickets[0].id);
    assert.equal(passed.holder_email, friend.email);
    assert.equal(passed.holder_name, '');
    assert.ok(!JSON.stringify(view).includes('Amankwah'), 'the new holder\'s account name never reaches the buyer');
  }
});
