// Regression (third transfers review, ruled by the coordinator): the one email
// rule (D4) takes a domain of dot-separated labels of letters, digits and
// inner hyphens, with at least one dot. Registration and transfers refuse the
// same strings; a refused transfer changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq, expectError } from '../helpers/api.mjs';
import { registerUser, setupPublishedEvent, buyTickets } from '../helpers/fixtures.mjs';

const badDomains = (tag) => [
  `${tag}@bad/domain.example`,
  `${tag}@bad domain.example`,
  `${tag}@example..org`,
  `${tag}@-edge.example.org`,
  `${tag}@localhost`,
];

function register(email) {
  return api('POST', '/api/auth/register', { body: { email, password: `pw-${uniq('p')}-long-enough`, name: 'Philippa Oduya' } });
}

test('registration refuses a domain that is not dot-separated labels', async () => {
  for (const email of badDomains(uniq('reg'))) expectError(await register(email), 400, 'validation_error');
  for (const email of [`${uniq('ok')}@example.test`, `${uniq('ok')}@mail.box-office.example.org`, `a..${uniq('ok')}@example.org`]) {
    assert.equal((await register(email)).status, 201, email);
  }
});

test('a transfer to such a domain is 400 and the holder, code and count are unchanged', async () => {
  const s = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const { tickets } = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 1);
  for (const email of badDomains(uniq('tr'))) {
    expectError(await api('POST', `/api/tickets/${tickets[0].id}/transfer`, { token: buyer.token, body: { to_email: email } }), 400, 'validation_error');
  }
  const read = await api('GET', `/api/tickets/${tickets[0].id}`, { token: buyer.token });
  assert.equal(read.status, 200);
  assert.equal(read.body.ticket.holder_email, buyer.email);
  assert.equal(read.body.ticket.transfer_count, 0);
  assert.ok(read.body.ticket.code === tickets[0].code, 'the code did not change');
  const ok = await api('POST', `/api/tickets/${tickets[0].id}/transfer`, { token: buyer.token, body: { to_email: `${uniq('ok')}@sub.example.test` } });
  assert.equal(ok.status, 200);
});
