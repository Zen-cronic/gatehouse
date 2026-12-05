// Addendum B part 2 with Addendum A: a team lead's ledger has fees_cents and
// tax_cents for the events they lead only.
//
// Music and Ottawa events get 10% tax and a 200 fee on a 1,000 ticket:
//   tax per ticket (1,200 x 0.10) = 120; one ticket 1,320.
// The buyer pays 2 tickets on Music and 1 on Ottawa, then one Music ticket is
// refunded (1,000 + 120 back, the 200 fee kept).
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { setupTeamOrg } from '../helpers/teams.mjs';
import { brief, buy, refund } from '../helpers/pricing.mjs';

let w;

async function price(key) {
  const { event, ticketType } = w.events[key];
  const base = `/api/orgs/${w.org.id}/events/${event.id}`;
  const e = await api('PATCH', base, { token: w.owner.token, body: { tax_rate_bps: 1000 } });
  assert.equal(e.status, 200, brief(e));
  const t = await api('PATCH', `${base}/ticket-types/${ticketType.id}`, { token: w.owner.token, body: { price_cents: 1000, fee_cents: 200 } });
  assert.equal(t.status, 200, brief(t));
}

before(async () => {
  w = await setupTeamOrg({ tickets: 0, price_cents: 1000 });
  await price('music');
  await price('ottawa');
  const buyer = await registerUser();
  const music = await buy(buyer.token, w.events.music.event.id, [{ ticket_type_id: w.events.music.ticketType.id, quantity: 2 }]);
  assert.equal(music.order.total_cents, 2640);
  await buy(buyer.token, w.events.ottawa.event.id, [{ ticket_type_id: w.events.ottawa.ticketType.id, quantity: 1 }]);
  const r = await refund(w.owner.token, w.org.id, music.order.id, [music.tickets[0].id]);
  assert.equal(r.status, 201, brief(r));
});

async function summaryFor(token) {
  const res = await api('GET', `/api/orgs/${w.org.id}/ledger?limit=100`, { token });
  assert.equal(res.status, 200, brief(res));
  return res.body.summary;
}

test('the owner summary covers both events', async () => {
  assert.deepEqual(await summaryFor(w.owner.token), {
    gross_cents: 2640 + 1320,
    refunded_cents: 1120,
    net_cents: 2640 + 1320 - 1120,
    fees_cents: 600,
    tax_cents: 240,
  });
});

test('A9: the lead of Music sees Music only, with fees and tax', async () => {
  assert.deepEqual(await summaryFor(w.users.leadMusic.token), {
    gross_cents: 2640, refunded_cents: 1120, net_cents: 1520, fees_cents: 400, tax_cents: 120,
  });
});

test('A9: the lead of Ottawa sees Ottawa only, with fees and tax', async () => {
  assert.deepEqual(await summaryFor(w.users.leadOttawaMemberMusic.token), {
    gross_cents: 1320, refunded_cents: 0, net_cents: 1320, fees_cents: 200, tax_cents: 120,
  });
});
