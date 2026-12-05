// Addendum A "Leads": a lead's webhook follows what they lead when the event fires (A12).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq } from '../helpers/api.mjs';
import { EVENT_TYPES, delivery, mustRegister, sleep, startReceiver } from '../helpers/webhooks.mjs';
import { mustAddTeamMember, mustMoveEvent, mustRemoveFromTeam, paid, teamWorld } from '../helpers/team-money.mjs';

const GRACE_MS = 2500;

let rx;

before(async () => {
  if (delivery.skip) return;
  rx = await startReceiver();
});

after(() => rx?.close());

// A world with webhooks for the owner, the Music lead and the Toronto lead.
async function world() {
  const w = await teamWorld({ tickets: 0 });
  const path = {};
  for (const who of ['owner', 'leadMusic', 'leadToronto']) {
    path[who] = `/hooks/${uniq(who)}`;
    await mustRegister(w.users[who].token, w.org.id, rx.url(path[who]), EVENT_TYPES);
  }
  return { w, path };
}

const paidIds = (p) => rx.at(p).filter((h) => h.json.type === 'order.paid').map((h) => h.json.data.order.id);

// Pays an order on `key` and waits until the owner webhook has it.
async function payAndSettle(w, path, key) {
  const p = await paid(w, key, 1);
  await waitForOrder(path.owner, p.order.id);
  return p;
}

async function waitForOrder(p, orderId) {
  const deadline = Date.now() + 15000;
  while (!paidIds(p).includes(orderId)) {
    if (Date.now() > deadline) throw new Error('timed out waiting for order.paid');
    await sleep(100);
  }
}

test('A12: removed from the team, the lead webhook receives nothing; made lead again, it receives new events', delivery, async () => {
  const { w, path } = await world();
  const lead = w.users.leadMusic;

  const first = await payAndSettle(w, path, 'music');
  await waitForOrder(path.leadMusic, first.order.id);

  await mustRemoveFromTeam(w.owner.token, w.org.id, w.teams.music.id, lead.id);
  const whileOut = await payAndSettle(w, path, 'music');
  const jazzWhileOut = await payAndSettle(w, path, 'jazz');
  await sleep(GRACE_MS);
  const got = paidIds(path.leadMusic);
  assert.ok(!got.includes(whileOut.order.id), 'no Music event while not a lead');
  assert.ok(!got.includes(jazzWhileOut.order.id), 'no Jazz event while not a lead');

  await mustAddTeamMember(w.owner.token, w.org.id, w.teams.music.id, lead.id, 'lead');
  const back = await payAndSettle(w, path, 'jazz');
  await waitForOrder(path.leadMusic, back.order.id);
  await sleep(GRACE_MS);
  assert.deepEqual(paidIds(path.leadMusic), [first.order.id, back.order.id], 'nothing from the gap is sent late');
});

test('A12: demoted to member of Music, the lead webhook receives nothing for Music', delivery, async () => {
  const { w, path } = await world();
  const lead = w.users.leadMusic;
  await mustRemoveFromTeam(w.owner.token, w.org.id, w.teams.music.id, lead.id);
  await mustAddTeamMember(w.owner.token, w.org.id, w.teams.music.id, lead.id, 'member');
  const p = await payAndSettle(w, path, 'music');
  await sleep(GRACE_MS);
  assert.ok(!paidIds(path.leadMusic).includes(p.order.id), 'a member who covers the event does not receive it');
});

test('A11: an event moved from Jazz to Sports stops reaching the Music lead and still reaches the Toronto lead', delivery, async () => {
  const { w, path } = await world();
  const before = await payAndSettle(w, path, 'jazz');
  await waitForOrder(path.leadMusic, before.order.id);
  await mustMoveEvent(w.owner.token, w.org.id, w.events.jazz.event.id, w.teams.sports.id);
  const moved = await payAndSettle(w, path, 'jazz');
  await waitForOrder(path.leadToronto, moved.order.id);
  await sleep(GRACE_MS);
  assert.ok(!paidIds(path.leadMusic).includes(moved.order.id), 'the Music lead no longer leads the moved event');
  assert.deepEqual(paidIds(path.leadToronto), [before.order.id, moved.order.id]);
});
