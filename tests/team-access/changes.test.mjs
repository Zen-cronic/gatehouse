// Addendum A: access to money follows team changes at once (demoting a lead, moving an event).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import {
  brief, getLedger, ledgerPages, money, mustAddTeamMember, mustMoveEvent, mustRefund, mustRemoveFromTeam, orgOrders, paid,
  refund, assertSummary, summaryOf, teamWorld,
} from '../helpers/team-money.mjs';

test('A10: a lead demoted to member of their team gets 403 on a refund they could do a moment before', async () => {
  const w = await teamWorld({ tickets: 0 });
  const lead = w.users.leadMusic;
  const before = await paid(w, 'music', 2);
  const later = await paid(w, 'jazz', 2);
  await mustRefund(lead.token, w, before.order, [before.tickets[0].id]);

  await mustRemoveFromTeam(w.owner.token, w.org.id, w.teams.music.id, lead.id);
  await mustAddTeamMember(w.owner.token, w.org.id, w.teams.music.id, lead.id, 'member');

  expectError(await refund(lead.token, w.org.id, later.order.id, [later.tickets[0].id]), 403, 'forbidden');
  expectError(await refund(lead.token, w.org.id, before.order.id, [before.tickets[1].id]), 403, 'forbidden');
  expectError(await getLedger(lead.token, w.org.id), 403, 'forbidden');
  const view = await api('GET', `/api/orders/${later.order.id}`, { token: lead.token });
  assert.equal(view.status, 200, `a member still sees the order: ${brief(view)}`);
});

test('A10: a member made lead of their team can refund at once', async () => {
  const w = await teamWorld({ tickets: 0 });
  const member = w.users.memberJazz;
  const p = await paid(w, 'jazz', 2);
  expectError(await refund(member.token, w.org.id, p.order.id, [p.tickets[0].id]), 403, 'forbidden');
  await mustRemoveFromTeam(w.owner.token, w.org.id, w.teams.jazz.id, member.id);
  await mustAddTeamMember(w.owner.token, w.org.id, w.teams.jazz.id, member.id, 'lead');
  await mustRefund(member.token, w, p.order, [p.tickets[0].id]);
});

test('A9 rule 8: an event moved from Music to Sports leaves the Music lead ledger and order list, and stays with the Toronto lead', async () => {
  const w = await teamWorld({ tickets: 2, price_cents: 1300 });
  const m = money();
  m.fixture(w);
  const extra = await paid(w, 'music', 3);
  m.payment(extra);
  await mustRefund(w.owner.token, w, extra.order, [extra.tickets[0].id]);
  m.refund(extra, [extra.tickets[0].id]);
  const musicOrders = [w.events.music.order.id, extra.order.id];
  const t = (who) => w.users[who].token;

  const leadBefore = await ledgerPages(t('leadMusic'), w.org.id);
  assertSummary(leadBefore.summaries.at(-1), summaryOf(m.of(['music', 'jazz'])), 'the Music lead had the Music entries');

  await mustMoveEvent(w.owner.token, w.org.id, w.events.music.event.id, w.teams.sports.id);

  // The Music lead: no entry, no order, 404 on the order and on a refund.
  const lead = await ledgerPages(t('leadMusic'), w.org.id);
  assert.ok(lead.items.every((e) => !musicOrders.includes(e.order_id)), 'no entry of the moved event');
  assertSummary(lead.summaries.at(-1), summaryOf(m.of(['jazz'])), 'the summary drops the moved event');
  const leadList = await orgOrders(t('leadMusic'), w.org.id);
  assert.ok(leadList.items.every((o) => !musicOrders.includes(o.id)), 'no order of the moved event');
  expectError(await api('GET', `/api/orders/${extra.order.id}`, { token: t('leadMusic') }), 404, 'not_found');
  expectError(await refund(t('leadMusic'), w.org.id, extra.order.id, [extra.tickets[1].id]), 404, 'not_found');

  // The Toronto lead still leads it (Sports is under Toronto).
  const toronto = await ledgerPages(t('leadToronto'), w.org.id);
  for (const id of musicOrders) assert.ok(toronto.items.some((e) => e.order_id === id), 'the Toronto lead keeps the entries');
  assertSummary(toronto.summaries.at(-1), summaryOf(m.of(['toronto', 'music', 'sports', 'jazz'])));

  // Members follow the event: Sports gains it, Music loses it.
  const sportsList = await orgOrders(t('memberSports'), w.org.id);
  for (const id of musicOrders) assert.ok(sportsList.items.some((o) => o.id === id), 'a Sports member now lists the order');
  const musicList = await orgOrders(t('memberMusic'), w.org.id);
  assert.ok(musicList.items.every((o) => !musicOrders.includes(o.id)), 'a Music member no longer lists the order');

  // Nobody else leads it: the Ottawa lead never had it.
  const ottawa = await ledgerPages(t('leadOttawaMemberMusic'), w.org.id);
  assert.ok(ottawa.items.every((e) => !musicOrders.includes(e.order_id)));
});

test('A10: after the move, the Toronto lead refunds the moved event and the Music lead cannot', async () => {
  const w = await teamWorld({ tickets: 2 });
  const order = w.events.music.order;
  const tickets = w.events.music.tickets;
  await mustMoveEvent(w.owner.token, w.org.id, w.events.music.event.id, w.teams.sports.id);
  expectError(await refund(w.users.leadMusic.token, w.org.id, order.id, [tickets[0].id]), 404, 'not_found');
  await mustRefund(w.users.leadToronto.token, w, order, [tickets[0].id]);
});
