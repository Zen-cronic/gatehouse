// Addendum A "Leads": who may create, list and delete webhooks once the org has teams (A11, A12).
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import {
  EVENT_TYPES, deleteWebhook, hookUrl, listDeliveries, listWebhooks, mustRegister, registerWebhook,
} from '../helpers/webhooks.mjs';
import { NON_LEADS, brief, mustRemoveFromTeam, teamWorld, walk } from '../helpers/team-money.mjs';

let w;

before(async () => {
  w = await teamWorld({ tickets: 0 });
});

const tok = (who) => w.users[who].token;
const hookPath = (id = '') => `/api/orgs/${w.org.id}/webhooks${id ? `/${id}` : ''}`;
const ids = (items) => items.map((h) => h.id).sort();

describe('leads may manage webhooks', () => {
  for (const who of ['leadMusic', 'leadToronto', 'leadOttawaMemberMusic']) {
    test(`A11: ${who} creates a webhook (201, secret shown once) and lists it`, async () => {
      const made = await mustRegister(tok(who), w.org.id, hookUrl(), EVENT_TYPES);
      assert.equal(typeof made.secret, 'string', 'the secret is returned on create');
      assert.equal(made.webhook.org_id, w.org.id);
      const list = await walk(tok(who), hookPath());
      assert.ok(list.items.some((h) => h.id === made.webhook.id), 'the lead lists their own webhook');
      assert.ok(list.items.every((h) => !('secret' in h)), 'the list has no secrets');
    });
  }

  test('A11: a lead deletes their own webhook with 204, and it is gone', async () => {
    const made = await mustRegister(tok('leadMusic'), w.org.id, hookUrl(), ['order.paid']);
    const res = await deleteWebhook(tok('leadMusic'), w.org.id, made.webhook.id);
    assert.equal(res.status, 204, brief(res));
    const owners = await walk(w.owner.token, hookPath());
    assert.ok(!owners.items.some((h) => h.id === made.webhook.id), 'the deleted webhook is gone for the owner too');
  });

  test('A11: a lead reads the deliveries of their own webhook', async () => {
    const made = await mustRegister(tok('leadMusic'), w.org.id, hookUrl(), ['order.paid']);
    const res = await listDeliveries(tok('leadMusic'), w.org.id, made.webhook.id);
    assert.equal(res.status, 200, brief(res));
    assert.ok(Array.isArray(res.body.items), brief(res));
  });

  test('D39: a lead registering an invalid body still gets 400', async () => {
    expectError(await registerWebhook(tok('leadMusic'), w.org.id, hookUrl(), []), 400, 'validation_error');
  });
});

describe('staff who lead nothing may not', () => {
  for (const who of NON_LEADS) {
    test(`A11: ${who} gets 403 on create, list, delete and deliveries`, async () => {
      const owned = await mustRegister(w.owner.token, w.org.id, hookUrl(), ['order.paid']);
      expectError(await registerWebhook(tok(who), w.org.id, hookUrl(), ['order.paid']), 403, 'forbidden');
      expectError(await listWebhooks(tok(who), w.org.id), 403, 'forbidden');
      expectError(await deleteWebhook(tok(who), w.org.id, owned.webhook.id), 403, 'forbidden');
      expectError(await listDeliveries(tok(who), w.org.id, owned.webhook.id), 403, 'forbidden');
    });
  }

  test('D1: staff in no team sending an invalid body get 403, not 400', async () => {
    expectError(await registerWebhook(tok('staffNoTeam'), w.org.id, 'not a url', []), 403, 'forbidden');
  });
});

describe('a lead sees only their own webhooks', () => {
  let byOwner;
  let byMusic;
  let byToronto;

  before(async () => {
    byOwner = await mustRegister(w.owner.token, w.org.id, hookUrl(), EVENT_TYPES);
    byMusic = await mustRegister(tok('leadMusic'), w.org.id, hookUrl(), EVENT_TYPES);
    byToronto = await mustRegister(tok('leadToronto'), w.org.id, hookUrl(), EVENT_TYPES);
  });

  test("A11: the lead of Music lists their own webhooks and not the owner's or another lead's", async () => {
    const list = await walk(tok('leadMusic'), hookPath());
    const seen = new Set(list.items.map((h) => h.id));
    assert.ok(seen.has(byMusic.webhook.id), 'their own webhook is listed');
    assert.ok(!seen.has(byOwner.webhook.id), "the owner's webhook is not listed");
    assert.ok(!seen.has(byToronto.webhook.id), "another lead's webhook is not listed, even a lead above them");
  });

  test("A11: the lead of Toronto does not list the Music lead's webhook (no flow down for webhooks)", async () => {
    const list = await walk(tok('leadToronto'), hookPath());
    assert.ok(!list.items.some((h) => h.id === byMusic.webhook.id));
  });

  for (const [label, target] of [['another lead', () => byToronto], ['the owner', () => byOwner]]) {
    test(`A11: a webhook of ${label} is 404 for the Music lead on delete and on its deliveries`, async () => {
      const id = target().webhook.id;
      expectError(await deleteWebhook(tok('leadMusic'), w.org.id, id), 404, 'not_found');
      expectError(await listDeliveries(tok('leadMusic'), w.org.id, id), 404, 'not_found');
      const owners = await walk(w.owner.token, hookPath());
      assert.ok(owners.items.some((h) => h.id === id), 'the refused delete removed nothing');
    });
  }

  test('A11: the owner lists every webhook of the org, leads included', async () => {
    const list = await walk(w.owner.token, hookPath());
    const seen = new Set(list.items.map((h) => h.id));
    for (const h of [byOwner, byMusic, byToronto]) assert.ok(seen.has(h.webhook.id), 'listed for the owner');
  });

  test("A11: the owner reads a lead's deliveries and deletes a lead's webhook", async () => {
    const extra = await mustRegister(tok('leadToronto'), w.org.id, hookUrl(), ['order.paid']);
    const deliveries = await listDeliveries(w.owner.token, w.org.id, extra.webhook.id);
    assert.equal(deliveries.status, 200, brief(deliveries));
    const res = await deleteWebhook(w.owner.token, w.org.id, extra.webhook.id);
    assert.equal(res.status, 204, brief(res));
    expectError(await deleteWebhook(tok('leadToronto'), w.org.id, extra.webhook.id), 404, 'not_found');
  });

  test("cross-tenant: the other org's owner gets 404 on this org's webhooks", async () => {
    const other = w.other.owner.token;
    expectError(await listWebhooks(other, w.org.id), 404, 'not_found');
    expectError(await deleteWebhook(other, w.org.id, byMusic.webhook.id), 404, 'not_found');
    expectError(await deleteWebhook(other, w.other.org.id, byMusic.webhook.id), 404, 'not_found');
  });
});

describe('a former lead (A12)', () => {
  test('A12: once removed from their team a lead gets 403 on the routes, and the owner still has their webhook', async () => {
    const v = await teamWorld({ tickets: 0 });
    const lead = v.users.leadMusic;
    const kept = await mustRegister(lead.token, v.org.id, hookUrl(), EVENT_TYPES);
    await mustRemoveFromTeam(v.owner.token, v.org.id, v.teams.music.id, lead.id);
    expectError(await registerWebhook(lead.token, v.org.id, hookUrl(), ['order.paid']), 403, 'forbidden');
    expectError(await listWebhooks(lead.token, v.org.id), 403, 'forbidden');
    expectError(await deleteWebhook(lead.token, v.org.id, kept.webhook.id), 403, 'forbidden');
    expectError(await listDeliveries(lead.token, v.org.id, kept.webhook.id), 403, 'forbidden');
    const owners = await walk(v.owner.token, `/api/orgs/${v.org.id}/webhooks`);
    assert.deepEqual(ids(owners.items.filter((h) => h.id === kept.webhook.id)), [kept.webhook.id], 'the webhook is kept');
  });

  test('A12: a lead of Ottawa removed from Ottawa but still a member of Music gets 403', async () => {
    const v = await teamWorld({ tickets: 0 });
    const lead = v.users.leadOttawaMemberMusic;
    await mustRegister(lead.token, v.org.id, hookUrl(), ['order.paid']);
    await mustRemoveFromTeam(v.owner.token, v.org.id, v.teams.ottawa.id, lead.id);
    expectError(await listWebhooks(lead.token, v.org.id), 403, 'forbidden');
  });
});
