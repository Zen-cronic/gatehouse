// Addendum B with Addendum A "Leads": a team lead's webhook receives
// ticket.transferred only for events they lead; an owner's receives all.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq } from '../helpers/api.mjs';
import { EVENT_TYPES, assertEnvelope, assertSigned, delivery, mustRegister, sleep, startReceiver, waitUntil } from '../helpers/webhooks.mjs';
import { keyOf, paid, teamWorld } from '../helpers/team-money.mjs';
import { freshEmail, mustTransfer } from '../helpers/transfers.mjs';

const TYPE = 'ticket.transferred';
const GRACE_MS = 2500;
const KEYS = ['toronto', 'music', 'sports', 'jazz', 'ottawa', 'none'];
const WHO = ['owner', 'leadMusic', 'leadToronto', 'leadOttawaMemberMusic'];

describe('ticket.transferred and team leads', delivery, () => {
  let rx;
  let w;
  const path = {};
  const hook = {};
  const sent = {};

  // The event keys whose transfers reached a path, sorted.
  const keysAt = (p) =>
    rx.at(p).filter((h) => h.json?.type === TYPE).map((h) => keyOf(w, h.json.data.ticket.event_id) ?? 'elsewhere').sort();

  before(async () => {
    rx = await startReceiver();
    w = await teamWorld({ tickets: 0 });
    for (const who of WHO) {
      path[who] = `/hooks/${uniq(who)}`;
      hook[who] = await mustRegister(w.users[who].token, w.org.id, rx.url(path[who]), [...EVENT_TYPES, TYPE]);
    }
    for (const key of KEYS) {
      const p = await paid(w, key, 1);
      const to = freshEmail(key);
      await mustTransfer(p.buyer.token, p.tickets[0].id, to);
      sent[key] = { ticketId: p.tickets[0].id, from: p.buyer.email, to };
    }
    await waitUntil(() => keysAt(path.owner).length >= KEYS.length, 30_000, 'every transfer on the owner webhook');
    await sleep(GRACE_MS);
  });

  after(() => rx?.close());

  test('rule 2: the owner webhook receives the transfer of every event, with or without a team', () => {
    assert.deepEqual(keysAt(path.owner), [...KEYS].sort());
  });

  test('A11: the Music lead webhook receives the transfers of Music and Jazz events only', () => {
    assert.deepEqual(keysAt(path.leadMusic), ['jazz', 'music']);
  });

  test('A11: the Toronto lead webhook receives the Toronto subtree, not Ottawa and not the event with no team', () => {
    assert.deepEqual(keysAt(path.leadToronto), ['jazz', 'music', 'sports', 'toronto']);
  });

  test('A11: a lead of Ottawa who is only a member of Music receives Ottawa, not the Music events they cover', () => {
    assert.deepEqual(keysAt(path.leadOttawaMemberMusic), ['ottawa']);
  });

  test('T15: a lead delivery carries {ticket, from_email, to_email} with no code and the lead webhook signature', () => {
    const hits = rx.at(path.leadMusic).filter((h) => h.json?.type === TYPE);
    assert.ok(hits.length > 0, 'the Music lead received a transfer');
    for (const hit of hits) {
      const body = assertEnvelope(hit, TYPE);
      const key = keyOf(w, body.data.ticket.event_id);
      assert.deepEqual(Object.keys(body.data).sort(), ['from_email', 'ticket', 'to_email']);
      assert.equal(body.data.ticket.id, sent[key].ticketId);
      assert.equal(body.data.from_email, sent[key].from);
      assert.equal(body.data.to_email, sent[key].to);
      assert.ok(!('code' in body.data.ticket), 'the ticket in the webhook has no code');
      assertSigned(hit, hook.leadMusic.secret);
    }
  });
});
