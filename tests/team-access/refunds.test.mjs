// Addendum A: who may refund an order once the org has teams (rule 5, rule 8, "Leads", A10).
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { brief, getLedger, mustMoveEvent, mustRefund, paid, refund, teamWorld } from '../helpers/team-money.mjs';

let w;

before(async () => {
  w = await teamWorld({ tickets: 0 });
});

const token = (who) => w.users[who].token;

// The order as the owner sees it, to check that a refused refund changed nothing.
async function ownerView(order) {
  const res = await api('GET', `/api/orders/${order.id}`, { token: w.owner.token });
  assert.equal(res.status, 200, `order detail: ${brief(res)}`);
  return res.body;
}

async function expectUntouched(p) {
  const view = await ownerView(p.order);
  assert.equal(view.order.status, 'paid', 'a refused refund leaves the order paid');
  assert.ok(view.tickets.every((t) => t.status === 'valid'), 'a refused refund voids no ticket');
}

async function canRefund(who, key) {
  const p = await paid(w, key, 2);
  const res = await refund(token(who), w.org.id, p.order.id, [p.tickets[0].id]);
  assert.equal(res.status, 201, `${who} refunding a ${key} order: ${brief(res)}`);
  assert.equal(res.body.order.status, 'partially_refunded', brief(res));
  assert.equal(res.body.refund.amount_cents, p.tickets[0].price_cents, brief(res));
}

async function refused(who, key, status, code) {
  const p = await paid(w, key, 2);
  const res = await refund(token(who), w.org.id, p.order.id, [p.tickets[0].id]);
  expectError(res, status, code);
  await expectUntouched(p);
}

describe('owners', () => {
  for (const key of ['toronto', 'music', 'sports', 'jazz', 'ottawa', 'none']) {
    test(`rule 2: the owner refunds an order of the ${key} event`, () => canRefund('owner', key));
  }

  test('rule 2: an owner who is also a member of Sports refunds an order of the Music event', () => canRefund('ownerInSports', 'music'));
  test('rule 2: an owner who is also a member of Sports refunds an order of the Ottawa event', () => canRefund('ownerInSports', 'ottawa'));
});

describe('the lead of Music', () => {
  test('A10: refunds an order of a Music event', () => canRefund('leadMusic', 'music'));
  test('A10: refunds an order of a Jazz event (a descendant team)', () => canRefund('leadMusic', 'jazz'));
  test('A10: 403 on an order of the event with no team, which they see but do not lead', () => refused('leadMusic', 'none', 403, 'forbidden'));
  test('A10 rule 7: 404 on an order of a Toronto event (parent team)', () => refused('leadMusic', 'toronto', 404, 'not_found'));
  test('A10 rule 7: 404 on an order of a Sports event (sibling team)', () => refused('leadMusic', 'sports', 404, 'not_found'));
  test('A10 rule 7: 404 on an order of an Ottawa event (other root)', () => refused('leadMusic', 'ottawa', 404, 'not_found'));
});

describe('the lead of Toronto', () => {
  for (const key of ['toronto', 'music', 'jazz', 'sports']) {
    test(`A10: refunds an order of the ${key} event (in the Toronto subtree)`, () => canRefund('leadToronto', key));
  }
  test('A10: 403 on an order of the event with no team', () => refused('leadToronto', 'none', 403, 'forbidden'));
  test('A10: 404 on an order of an Ottawa event', () => refused('leadToronto', 'ottawa', 404, 'not_found'));
});

describe('a lead of Ottawa who is a plain member of Music', () => {
  test('A10: refunds an order of the Ottawa event', () => canRefund('leadOttawaMemberMusic', 'ottawa'));
  test('A10: 403 on an order of a Music event, which they cover but do not lead', () => refused('leadOttawaMemberMusic', 'music', 403, 'forbidden'));
  test('A10: 403 on an order of a Jazz event, which they cover but do not lead', () => refused('leadOttawaMemberMusic', 'jazz', 403, 'forbidden'));
  test('A10: 404 on an order of a Sports event', () => refused('leadOttawaMemberMusic', 'sports', 404, 'not_found'));
});

describe('team members and staff who lead nothing', () => {
  test('A10: a member of Music gets 403 on an order of a Music event', () => refused('memberMusic', 'music', 403, 'forbidden'));
  test('A10: a member of Music gets 403 on an order of a Jazz event', () => refused('memberMusic', 'jazz', 403, 'forbidden'));
  test('A10: a member of Music gets 403 on an order of the event with no team', () => refused('memberMusic', 'none', 403, 'forbidden'));
  test('A10 rule 8: a member of Music gets 404 on an order of a Sports event', () => refused('memberMusic', 'sports', 404, 'not_found'));
  test('A10: a member of Jazz gets 403 on an order of a Jazz event', () => refused('memberJazz', 'jazz', 403, 'forbidden'));
  test('A10 rule 7: a member of Jazz gets 404 on an order of a Music event', () => refused('memberJazz', 'music', 404, 'not_found'));
  test('A10: a member of Sports gets 403 on an order of a Sports event', () => refused('memberSports', 'sports', 403, 'forbidden'));
  test('A10 rule 8: a member of Sports gets 404 on an order of a Toronto event', () => refused('memberSports', 'toronto', 404, 'not_found'));
  for (const key of ['music', 'ottawa', 'none']) {
    test(`rule 3: staff in no team get 403 on an order of the ${key} event, as before`, () => refused('staffNoTeam', key, 403, 'forbidden'));
  }
});

describe('check order (D1, A1)', () => {
  test('D1: a lead sending a malformed body for an order they cannot see gets 404, not 400', async () => {
    const p = await paid(w, 'sports', 1);
    const res = await refund(token('leadMusic'), w.org.id, p.order.id, null, { body: { ticket_ids: 'not-a-list' } });
    expectError(res, 404, 'not_found');
  });

  test('D1: a lead sending a malformed body for an order they see but do not lead gets 403, not 400', async () => {
    const p = await paid(w, 'none', 1);
    const res = await refund(token('leadMusic'), w.org.id, p.order.id, null, { body: { ticket_ids: 'not-a-list' } });
    expectError(res, 403, 'forbidden');
  });

  test('D1: a lead with a malformed body for an order they lead gets 400', async () => {
    const p = await paid(w, 'jazz', 1);
    const res = await refund(token('leadMusic'), w.org.id, p.order.id, null, { body: { ticket_ids: 'not-a-list' } });
    expectError(res, 400, 'validation_error');
  });

  test('A10: a lead gets 409 already_refunded on a ticket they refunded before', async () => {
    const p = await paid(w, 'music', 2);
    await mustRefund(token('leadMusic'), w, p.order, [p.tickets[0].id]);
    const res = await refund(token('leadMusic'), w.org.id, p.order.id, [p.tickets[0].id]);
    expectError(res, 409, 'already_refunded');
  });

  test('cross-tenant: the owner of another org gets 404 on an order of this org', async () => {
    const p = await paid(w, 'music', 1);
    const res = await refund(w.other.owner.token, w.org.id, p.order.id, [p.tickets[0].id]);
    expectError(res, 404, 'not_found');
    const viaOwnOrg = await refund(w.other.owner.token, w.other.org.id, p.order.id, [p.tickets[0].id]);
    expectError(viaOwnOrg, 404, 'not_found');
    await expectUntouched(p);
  });
});

describe('idempotency of a lead refund (D26)', () => {
  test('D26: the same key twice from a lead refunds once and returns the original refund', async () => {
    const p = await paid(w, 'jazz', 3);
    const key = `lead-refund-${p.order.id}`;
    const first = await refund(token('leadMusic'), w.org.id, p.order.id, [p.tickets[0].id], { key });
    assert.equal(first.status, 201, brief(first));
    const again = await refund(token('leadMusic'), w.org.id, p.order.id, [p.tickets[0].id], { key });
    assert.equal(again.status, 201, brief(again));
    assert.equal(again.body.refund.id, first.body.refund.id, 'the replay returns the same refund');
    const view = await ownerView(p.order);
    assert.equal(view.tickets.filter((t) => t.status === 'void').length, 1, 'one ticket is void');
    const ledger = await getLedger(w.owner.token, w.org.id, 'limit=100');
    assert.equal(ledger.status, 200, brief(ledger));
    const refunds = ledger.body.items.filter((e) => e.order_id === p.order.id && e.type === 'refund');
    assert.equal(refunds.length, 1, 'one refund entry for one key');
  });

  test('D26: the same key with other tickets from a lead is 409 idempotency_conflict', async () => {
    const p = await paid(w, 'music', 3);
    const key = `lead-refund-conflict-${p.order.id}`;
    const first = await refund(token('leadMusic'), w.org.id, p.order.id, [p.tickets[0].id], { key });
    assert.equal(first.status, 201, brief(first));
    const other = await refund(token('leadMusic'), w.org.id, p.order.id, [p.tickets[1].id], { key });
    expectError(other, 409, 'idempotency_conflict');
    const view = await ownerView(p.order);
    assert.equal(view.tickets.filter((t) => t.status === 'void').length, 1, 'the conflict refunds nothing');
  });

  test('D26: a refund refused with 403 does not use up its key', async () => {
    const seen = await paid(w, 'none', 2);
    const led = await paid(w, 'music', 2);
    const key = `lead-refund-refused-${led.order.id}`;
    const refusedRes = await refund(token('leadMusic'), w.org.id, seen.order.id, [seen.tickets[0].id], { key });
    expectError(refusedRes, 403, 'forbidden');
    const res = await refund(token('leadMusic'), w.org.id, led.order.id, [led.tickets[0].id], { key });
    assert.equal(res.status, 201, `the key is still free: ${brief(res)}`);
    await expectUntouched(seen);
  });
  test('D26 rule 8: a replay after the lead loses sight of the event is 404, and the refund stays single', async () => {
    const v = await teamWorld({ tickets: 2 });
    const lead = v.users.leadMusic;
    const { order, tickets } = v.events.music;
    const key = `lead-refund-moved-${order.id}`;
    const first = await refund(lead.token, v.org.id, order.id, [tickets[0].id], { key });
    assert.equal(first.status, 201, brief(first));
    await mustMoveEvent(v.owner.token, v.org.id, v.events.music.event.id, v.teams.ottawa.id);
    const again = await refund(lead.token, v.org.id, order.id, [tickets[0].id], { key });
    expectError(again, 404, 'not_found');
    const ledger = await getLedger(v.owner.token, v.org.id, 'limit=100');
    assert.equal(ledger.status, 200, brief(ledger));
    assert.equal(ledger.body.items.filter((e) => e.order_id === order.id && e.type === 'refund').length, 1, 'exactly one refund entry');
  });
});
