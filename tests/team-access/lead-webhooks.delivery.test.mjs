// Addendum A "Leads": a lead's webhook receives only events of the events they lead; an owner's receives all.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq } from '../helpers/api.mjs';
import { buyTickets, createTicketType, registerUser } from '../helpers/fixtures.mjs';
import { cancelEvent, checkIn, joinWaitlist, myOrders, waitlistMe } from '../helpers/refunds.mjs';
import {
  EVENT_TYPES, assertEnvelope, assertSigned, delivery, mustRegister, sleep, startReceiver, waitUntil,
} from '../helpers/webhooks.mjs';
import { EVENT_KEYS, brief, keyOf, mustRefund, paid, teamWorld } from '../helpers/team-money.mjs';

const GRACE_MS = 2500;
const CANCELLED = ['jazz', 'sports', 'none'];

let rx;
let w;
const hooks = {};
const path = {};

// What a delivery is about: "<type>:<event key>".
function label(hit) {
  const { type, data } = hit.json;
  const eventId = type === 'event.cancelled' ? data.event.id : type === 'ticket.checked_in' ? data.ticket.event_id : data.order.event_id;
  return `${type}:${keyOf(w, eventId) ?? 'elsewhere'}`;
}

const labels = (p) => rx.at(p).map(label).sort();

function expected(keys) {
  const out = [];
  for (const k of keys) out.push(`order.paid:${k}`, `order.refunded:${k}`, `ticket.checked_in:${k}`);
  for (const k of CANCELLED.filter((c) => keys.includes(c))) out.push(`order.refunded:${k}`, `event.cancelled:${k}`);
  return out.sort();
}

before(async () => {
  if (delivery.skip) return;
  rx = await startReceiver();
  w = await teamWorld({ tickets: 0 });
  for (const who of ['owner', 'leadMusic', 'leadToronto', 'leadOttawaMemberMusic']) {
    path[who] = `/hooks/${uniq(who)}`;
    hooks[who] = await mustRegister(w.users[who].token, w.org.id, rx.url(path[who]), EVENT_TYPES);
  }
  path.other = `/hooks/${uniq('other')}`;
  hooks.other = await mustRegister(w.other.owner.token, w.other.org.id, rx.url(path.other), EVENT_TYPES);

  // On every event: a paid order of 3, one ticket refunded, one checked in.
  // Then three events are cancelled, which refunds the rest (D33).
  for (const key of EVENT_KEYS) {
    const p = await paid(w, key, 3);
    await mustRefund(w.owner.token, w, p.order, [p.tickets[0].id]);
    const door = await checkIn(w.owner.token, w.org.id, w.events[key].event.id, p.tickets[1].code);
    assert.equal(door.status, 200, `check-in on ${key}: ${brief(door)}`);
  }
  for (const key of CANCELLED) {
    const res = await cancelEvent(w.owner.token, w.org.id, w.events[key].event.id);
    assert.equal(res.status, 200, `cancel ${key}: ${brief(res)}`);
  }
  await rx.waitFor(path.owner, expected(EVENT_KEYS).length, 30000);
  await sleep(GRACE_MS);
});

after(() => rx?.close());

test('A11 rule 2: the owner webhook receives every event of every event, with or without a team', delivery, () => {
  assert.deepEqual(labels(path.owner), expected(EVENT_KEYS));
});

test('A11: the Music lead webhook receives the four types for Music and Jazz events only', delivery, () => {
  assert.deepEqual(labels(path.leadMusic), expected(['music', 'jazz']));
});

test('A11 rule 7: the Music lead webhook gets nothing from Toronto, Sports, Ottawa or the event with no team', delivery, () => {
  const keys = new Set(labels(path.leadMusic).map((l) => l.split(':')[1]));
  for (const k of ['toronto', 'sports', 'ottawa', 'none']) assert.ok(!keys.has(k), `nothing from ${k}`);
});

test('A11: the Toronto lead webhook receives the Toronto subtree and not Ottawa or no team', delivery, () => {
  assert.deepEqual(labels(path.leadToronto), expected(['toronto', 'music', 'sports', 'jazz']));
});

test('A11: a lead of Ottawa who is a member of Music gets Ottawa only, not the Music events they cover', delivery, () => {
  assert.deepEqual(labels(path.leadOttawaMemberMusic), expected(['ottawa']));
});

test('A11: lead deliveries carry the usual envelope and their own signature', delivery, () => {
  for (const who of ['leadMusic', 'leadToronto']) {
    for (const hit of rx.at(path[who])) assertEnvelope(hit, hit.json.type);
    assertSigned(rx.at(path[who])[0], hooks[who].secret);
  }
});

test("cross-tenant: nothing reaches the second org's webhook, which still gets its own events", delivery, async () => {
  assert.equal(rx.at(path.other).length, 0, 'no event of this org reached the other org');
  const buyer = await registerUser();
  const own = await buyTickets(buyer.token, w.other.event.id, w.other.ticketType.id, 1);
  await rx.waitFor(path.other, 1);
  await sleep(GRACE_MS);
  assert.deepEqual(rx.at(path.other).map((h) => [h.json.type, h.json.data.order.id]), [['order.paid', own.order.id]]);
  assert.ok(!rx.at(path.owner).some((h) => h.json.data.order?.id === own.order.id), 'the other org event did not reach this org');
});

// Runs after the tests above, so its extra deliveries do not change their sets.
test('A11 rule 9: a waitlist promotion on a Music event reaches the Music lead and the owner, not the Ottawa lead', delivery, async () => {
  const promoted = (p) => rx.at(p).filter((h) => h.json.type === 'waitlist.promoted');
  const { event } = w.events.music;
  const tt = await createTicketType(w.owner.token, w.org.id, event.id, { name: 'Front Row', quantity: 1, price_cents: 1900 });
  const holder = await registerUser();
  const sold = await buyTickets(holder.token, event.id, tt.id, 1);

  // A member of another team joins as a buyer (rule 9).
  const fan = w.users.memberSports;
  const joined = await joinWaitlist(fan.token, event.id, tt.id);
  assert.equal(joined.status, 201, brief(joined));
  const me = await waitlistMe(fan.token, event.id, tt.id);
  assert.equal(me.status, 200, brief(me));
  assert.equal(me.body.position, 1, brief(me));

  await mustRefund(w.owner.token, w, sold.order, [sold.tickets[0].id]);
  const order = await waitUntil(async () => (await myOrders(fan.token)).find((o) => o.event_id === event.id && o.status === 'pending'), 15000, 'the promoted order');
  assert.equal(order.items[0].ticket_type_id, tt.id);

  await waitUntil(() => promoted(path.owner).length >= 1 && promoted(path.leadMusic).length >= 1, 15000, 'waitlist.promoted');
  await sleep(GRACE_MS);
  for (const who of ['owner', 'leadMusic']) {
    const hits = promoted(path[who]);
    assert.equal(hits.length, 1, `one waitlist.promoted for ${who}`);
    assert.equal(hits[0].json.data.order.id, order.id);
    assertEnvelope(hits[0], 'waitlist.promoted');
  }
  assert.equal(promoted(path.leadOttawaMemberMusic).length, 0, 'none for the Ottawa lead');
});
