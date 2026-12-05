// Addendum B: the ticket.transferred webhook. It is a known event type, a
// transfer delivers it once with {ticket, from_email, to_email} and no code,
// and it stays inside the org of the ticket's event.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError, uniq } from '../helpers/api.mjs';
import { buyTickets, registerUser } from '../helpers/fixtures.mjs';
import {
  EVENT_TYPES, TICKET_KEYS_NO_CODE, assertEnvelope, assertKeys, assertSigned, delivery, hookUrl, listWebhooks, mustRegister,
  registerWebhook, setupOrg, sleep, startReceiver, waitUntil,
} from '../helpers/webhooks.mjs';
import {
  brief, freshEmail, leaks, mustTransfer, postTransfer, readTicket, refund, refused, transfer, transferWorld,
} from '../helpers/transfers.mjs';

const TYPE = 'ticket.transferred';
const GRACE_MS = 2500;

describe('ticket.transferred: registration', () => {
  let org;
  let owner;

  before(async () => {
    ({ org, owner } = await setupOrg());
  });

  test('T23: ticket.transferred is accepted as an event type at registration', async () => {
    const res = await registerWebhook(owner.token, org.id, hookUrl(), [TYPE]);
    assert.ok(res.status === 201, `registration: ${brief(res)}`);
    assert.deepEqual(res.body.webhook.events, [TYPE]);
    const listed = await listWebhooks(owner.token, org.id);
    assert.ok(listed.status === 200, `list: ${brief(listed)}`);
    assert.deepEqual(listed.body.items.find((h) => h.id === res.body.webhook.id)?.events, [TYPE]);
  });

  test('T23: it is accepted beside the five older types', async () => {
    const res = await registerWebhook(owner.token, org.id, hookUrl(), [...EVENT_TYPES, TYPE]);
    assert.ok(res.status === 201, `registration: ${brief(res)}`);
    assert.deepEqual([...res.body.webhook.events].sort(), [...EVENT_TYPES, TYPE].sort());
  });

  for (const near of ['ticket.transfered', 'ticket.transfer', 'TICKET.TRANSFERRED', 'ticket_transferred']) {
    test(`D39: the near miss "${near}" is still refused: 400 validation_error`, async () => {
      expectError(await registerWebhook(owner.token, org.id, hookUrl(), [near]), 400, 'validation_error');
      expectError(await registerWebhook(owner.token, org.id, hookUrl(), [TYPE, near]), 400, 'validation_error');
    });
  }
});

describe('ticket.transferred: delivery', delivery, () => {
  let rx;
  let w;
  let friend;
  const path = {};
  const hook = {};

  const transferred = (p) => rx.at(p).filter((h) => h.json?.type === TYPE);
  const waitFor = (p, count) => waitUntil(() => (transferred(p).length >= count ? transferred(p) : null), 15_000, `${count} ${TYPE} on ${p}`);
  const about = (p, ticketId) => transferred(p).filter((h) => h.json.data?.ticket?.id === ticketId);

  before(async () => {
    rx = await startReceiver();
    w = await transferWorld({ tickets: 6 });
    friend = await registerUser({ name: 'Ignatius Valderrama' });
    for (const [key, types] of [['only', [TYPE]], ['all', [...EVENT_TYPES, TYPE]], ['older', EVENT_TYPES]]) {
      path[key] = `/hooks/${uniq(key)}`;
      hook[key] = await mustRegister(w.owner.token, w.org.id, rx.url(path[key]), types);
    }
    const elsewhere = await transferWorld({ tickets: 1 });
    path.elsewhere = `/hooks/${uniq('elsewhere')}`;
    hook.elsewhere = await mustRegister(elsewhere.owner.token, elsewhere.org.id, rx.url(path.elsewhere), [...EVENT_TYPES, TYPE]);
    w.elsewhere = elsewhere;
  });

  after(() => rx?.close());

  test('T15: a transfer delivers ticket.transferred with {ticket, from_email, to_email}, the ticket without its code', async () => {
    const t = w.tickets[0];
    const answered = await mustTransfer(w.buyer.token, t.id, friend.email);
    const now = await readTicket(friend.token, t.id);
    await waitFor(path.only, 1);
    const [hit] = about(path.only, t.id);
    assert.ok(hit, 'the transfer reached the webhook');
    const body = assertEnvelope(hit, TYPE);
    assert.deepEqual(Object.keys(body.data).sort(), ['from_email', 'ticket', 'to_email']);
    assert.equal(body.data.from_email, w.buyer.email);
    assert.equal(body.data.to_email, friend.email);
    const { ticket } = body.data;
    assertKeys(ticket, [...TICKET_KEYS_NO_CODE, 'transfer_count'], 'ticket');
    assert.ok(!('code' in ticket), 'the ticket in the webhook has no code');
    assert.equal(ticket.id, t.id);
    assert.equal(ticket.order_id, w.order.id);
    assert.equal(ticket.event_id, w.event.id);
    assert.equal(ticket.ticket_type_id, w.ticketType.id);
    assert.equal(ticket.holder_email, friend.email, 'the ticket is shown as it is after the transfer');
    assert.equal(ticket.status, 'valid');
    assert.ok(ticket.transfer_count === 1 && answered.transfer_count === 1, 'transfer_count is 1');
    assert.equal(ticket.price_cents, 2500);
    assertSigned(hit, hook.only.secret);
    assert.ok(!leaks({ text: hit.raw.toString('utf8') }, t.code), 'the old code is not in the body');
    assert.ok(!leaks({ text: hit.raw.toString('utf8') }, now.code), 'the new code is not in the body');
  });

  test('T15: a second transfer of the same ticket names the holder it left and an address with no account', async () => {
    const t = w.tickets[1];
    const to = freshEmail('nobody');
    await mustTransfer(w.buyer.token, t.id, friend.email);
    await mustTransfer(friend.token, t.id, to);
    await waitUntil(() => about(path.only, t.id).length >= 2, 15_000, 'two deliveries for the ticket');
    const hits = about(path.only, t.id);
    const second = hits.find((h) => h.json.data.to_email === to);
    assert.ok(second, 'the second transfer was delivered');
    assert.equal(second.json.data.from_email, friend.email);
    assert.equal(second.json.data.ticket.holder_email, to);
    assert.ok(second.json.data.ticket.transfer_count === 2, 'transfer_count is 2');
    const first = hits.find((h) => h.json.data.to_email === friend.email);
    assert.equal(first.json.data.from_email, w.buyer.email);
    assert.notEqual(first.json.id, second.json.id, 'each transfer is its own event');
  });

  test('T15: each transfer is delivered exactly once to each subscribed webhook, and not to one without the type', async () => {
    const t = w.tickets[2];
    await buyTickets(friend.token, w.event.id, w.ticketType.id, 1);
    await mustTransfer(w.buyer.token, t.id, freshEmail());
    await waitUntil(() => about(path.only, t.id).length >= 1 && about(path.all, t.id).length >= 1, 15_000, 'both subscribed webhooks');
    await waitUntil(() => rx.at(path.older).some((h) => h.json?.type === 'order.paid'), 15_000, 'order.paid on the third webhook');
    await sleep(GRACE_MS);
    assert.equal(about(path.only, t.id).length, 1, 'once to the webhook that asks only for this type');
    assert.equal(about(path.all, t.id).length, 1, 'once to the webhook that asks for every type');
    assertSigned(about(path.all, t.id)[0], hook.all.secret);
    assert.equal(transferred(path.older).length, 0, 'none to the webhook registered for the five older types');
    assert.ok(rx.at(path.only).every((h) => h.json?.type === TYPE), 'the webhook that asks only for this type gets nothing else');
  });

  test('T15: a refused transfer delivers nothing', async () => {
    const t = w.tickets[3];
    const voided = w.tickets[4];
    refused(await transfer(w.buyer.token, t.id, 'not-an-email'), 400, 'validation_error');
    refused(await postTransfer(w.buyer.token, t.id, {}), 400, 'validation_error');
    expectError(await transfer(w.stranger.token, t.id, freshEmail()), 404, 'not_found');
    const refunded = await refund(w.owner.token, w.org.id, w.order.id, [voided.id]);
    assert.ok(refunded.status === 201, brief(refunded));
    refused(await transfer(w.buyer.token, voided.id, freshEmail()), 409, 'ticket_void');
    const marker = w.tickets[5];
    await mustTransfer(w.buyer.token, marker.id, freshEmail());
    await waitUntil(() => about(path.only, marker.id).length >= 1, 15_000, 'the transfer made after the refused ones');
    await sleep(GRACE_MS);
    assert.equal(about(path.only, t.id).length, 0, 'nothing for the ticket whose transfers were refused');
    assert.equal(about(path.only, voided.id).length, 0, 'nothing for the void ticket');
  });

  test('T15: other orgs receive nothing, and their own transfers stay with them', async () => {
    await sleep(GRACE_MS);
    assert.equal(transferred(path.elsewhere).length, 0, 'no transfer of this org reached the other org');
    const { elsewhere } = w;
    await mustTransfer(elsewhere.buyer.token, elsewhere.tickets[0].id, freshEmail());
    await waitFor(path.elsewhere, 1);
    await sleep(GRACE_MS);
    assert.deepEqual(transferred(path.elsewhere).map((h) => h.json.data.ticket.id), [elsewhere.tickets[0].id]);
    assert.equal(about(path.only, elsewhere.tickets[0].id).length, 0, 'the other org transfer did not reach this org');
    assert.equal(about(path.all, elsewhere.tickets[0].id).length, 0, 'the other org transfer did not reach this org');
  });
});
