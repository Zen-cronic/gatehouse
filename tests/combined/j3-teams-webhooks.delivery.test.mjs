// Journey 3, webhooks: Addendum A lead webhooks over Addendum B's ticket.transferred
// and the order events of an event with fees and tax. Runs only when
// WEBHOOK_TEST_HOST is set and the stack allows that host (HARNESS.md).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { teamWorld, person, order, pay, refund, transfer, api, expectOk, sleep } from '../helpers/combined.mjs';
import { startReceiver, delivery, hasCodeKey, assertSigned } from '../helpers/webhooks.mjs';

const TYPES = ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled', 'ticket.transferred'];
let rx;
after(async () => rx?.close());

test('J3: a lead\'s webhook gets ticket.transferred and order events of the events they lead only; the owner\'s gets all; no code is ever sent', delivery, async () => {
  rx = await startReceiver();
  const w = await teamWorld();
  const hook = async (who, path) => expectOk(await api('POST', `/api/orgs/${w.org.id}/webhooks`, {
    token: w.u[who].token, body: { url: rx.url(path), events: TYPES },
  }), 201, `${who} registers`);
  const hooks = { owner: await hook('owner', '/owner'), lead: await hook('lead', '/lead'), sibLead: await hook('sibLead', '/sib') };

  const buyer = await person('buyer');
  const friend = await person('friend');
  const music = expectOk(await pay(buyer.token, expectOk(await order(buyer.token, w.music.event.id, [{ ticket_type_id: w.music.tt.id, quantity: 2 }]), 201).order.id), 200);
  const [t1, t2] = music.tickets;
  expectOk(await transfer(buyer.token, t1.id, friend.email), 200, 'transfer');
  expectOk(await refund(w.owner.token, w.org.id, music.order.id, [t2.id]), 201, 'refund');
  const sports = expectOk(await pay(buyer.token, expectOk(await order(buyer.token, w.sports.event.id, [{ ticket_type_id: w.sports.tt.id, quantity: 1 }]), 201).order.id), 200);

  // Owner webhooks "receive everything, as before": 3 for music, 1 for sports.
  const ownerHits = await rx.waitFor('/owner', 4, 30000);
  // Addendum A Leads, "it only receives events for events the lead leads when the event fires"
  const leadHits = await rx.waitFor('/lead', 3, 30000);
  const sibHits = await rx.waitFor('/sib', 1, 30000);
  await sleep(3000); // gated file: a grace period for any delivery that should not come
  const typesOf = (path) => rx.at(path).map((h) => `${h.json?.type}:${h.json?.data?.order?.id ?? h.json?.data?.ticket?.order_id}`).sort();
  assert.deepEqual(typesOf('/lead'), [`order.paid:${music.order.id}`, `order.refunded:${music.order.id}`, `ticket.transferred:${music.order.id}`].sort());
  assert.deepEqual(typesOf('/sib'), [`order.paid:${sports.order.id}`]);
  assert.equal(rx.at('/owner').length, 4, 'one logical delivery per action');
  assert.ok(ownerHits.length >= 4 && leadHits.length >= 3 && sibHits.length >= 1);

  // Addendum B 4, "Its data holds the ticket without its code, plus from_email and to_email."
  const tt = rx.at('/lead').find((h) => h.json.type === 'ticket.transferred').json;
  assert.equal(tt.data.ticket.id, t1.id);
  assert.equal(tt.data.from_email.toLowerCase(), buyer.email);
  assert.equal(tt.data.to_email.toLowerCase(), friend.email);
  assert.equal(tt.data.ticket.holder_email.toLowerCase(), friend.email);
  // Base Webhooks, "Ticket codes are never sent in webhooks."
  for (const h of rx.hits) {
    assert.equal(hasCodeKey(h.json?.data), false, `${h.json?.type} carries no code`);
    for (const c of [t1.code, t2.code]) assert.ok(!h.raw.toString('utf8').includes(c), 'no code text');
  }
  // The order events carry the amounts of an order with a fee and tax (Addendum B 2).
  const paid = rx.at('/lead').find((h) => h.json.type === 'order.paid').json;
  assert.equal(paid.data.order.total_cents, 2 * w.each);
  const refunded = rx.at('/lead').find((h) => h.json.type === 'order.refunded').json;
  assert.equal(refunded.data.refund.amount_cents, w.price + w.tax);
  for (const h of rx.at('/lead')) assertSigned(h, hooks.lead.secret);
});
