// Addendum A: the ledger once the org has teams (rule 5, "Leads", A9).
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import {
  EVENT_KEYS, LEADS, NON_LEADS, brief, entryKey, getLedger, leadOfEmptyTeam, ledgerPages, money, mustRefund,
  mustAddTeamMember, mustRemoveFromTeam, paid, assertSummary, summaryOf, teamWorld,
} from '../helpers/team-money.mjs';

const ZERO = { gross_cents: 0, refunded_cents: 0, net_cents: 0 };
const leads = Object.keys(LEADS).filter((k) => LEADS[k].length > 0);

let w;
let m;

// Each event: the fixture's paid order of 2, one more paid order of 3, and a
// refund on most events, some of them by a lead. Prices vary per order size.
before(async () => {
  w = await teamWorld({ tickets: 2, price_cents: 1700 });
  m = money();
  m.fixture(w);
  for (const key of EVENT_KEYS) {
    const p = await paid(w, key, 3);
    m.payment(p);
    if (key === 'toronto') continue;
    const ids = key === 'jazz' ? [p.tickets[0].id, p.tickets[1].id] : [p.tickets[0].id];
    const by = key === 'jazz' ? w.users.leadMusic.token : w.owner.token;
    await mustRefund(by, w, p.order, ids);
    m.refund(p, ids);
  }
});

const keys = (entries) => entries.map(entryKey).sort();

describe('owners see the whole org', () => {
  for (const who of ['owner', 'ownerInSports']) {
    test(`A9 rule 2: ${who} sees every entry and a summary of the whole org`, async () => {
      const { items, summaries } = await ledgerPages(w.users[who].token, w.org.id);
      assert.deepEqual(keys(items), keys(m.of(EVENT_KEYS)));
      assertSummary(summaries.at(-1), summaryOf(m.of(EVENT_KEYS)));
    });
  }

  test('A9: the owner summary has the numbers this test paid and refunded', async () => {
    const res = await getLedger(w.owner.token, w.org.id);
    assert.equal(res.status, 200, brief(res));
    // 6 events: 2 + 3 tickets each at 1700; refunds of 1 ticket on 4 events and 2 on Jazz.
    assertSummary(res.body.summary, { gross_cents: 6 * 5 * 1700, refunded_cents: 6 * 1700, net_cents: 24 * 1700 });
  });
});

describe('leads see only the events they lead', () => {
  for (const who of leads) {
    test(`A9: ${who} sees exactly the entries of ${LEADS[who].join(', ')}`, async () => {
      const res = await getLedger(w.users[who].token, w.org.id, 'limit=100');
      assert.equal(res.status, 200, brief(res));
      assert.deepEqual(Object.keys(res.body).sort(), ['items', 'next_cursor', 'summary'], brief(res));
      assert.deepEqual(keys(res.body.items), keys(m.of(LEADS[who])));
      assertSummary(res.body.summary, summaryOf(m.of(LEADS[who])), 'summary covers the same entries');
    });
  }

  test('A9: the lead of Music has the Music and Jazz numbers only', async () => {
    const res = await getLedger(w.users.leadMusic.token, w.org.id);
    assert.equal(res.status, 200, brief(res));
    // Music: 5 tickets paid, 1 refunded. Jazz: 5 paid, 2 refunded.
    assertSummary(res.body.summary, { gross_cents: 10 * 1700, refunded_cents: 3 * 1700, net_cents: 7 * 1700 });
  });

  test('A9: the lead of Ottawa who is a member of Music does not see Music entries', async () => {
    const res = await getLedger(w.users.leadOttawaMemberMusic.token, w.org.id);
    assert.equal(res.status, 200, brief(res));
    const orderIds = new Set(res.body.items.map((e) => e.order_id));
    for (const e of m.of(['music', 'jazz', 'none'])) assert.ok(!orderIds.has(e.order_id), 'a covered but not led entry is hidden');
    assertSummary(res.body.summary, { gross_cents: 5 * 1700, refunded_cents: 1700, net_cents: 4 * 1700 });
  });

  test('A9: nobody but the owners sees entries of the event with no team', async () => {
    const none = new Set(m.byEvent.none.map((e) => e.order_id));
    for (const who of leads) {
      const { items } = await ledgerPages(w.users[who].token, w.org.id);
      assert.ok(items.every((e) => !none.has(e.order_id)), `${who} sees no entry of the event with no team`);
    }
  });

  test('A9: a lead of a team with no events gets 200, no entries and a zero summary', async () => {
    const { lead } = await leadOfEmptyTeam(w);
    const res = await getLedger(lead.token, w.org.id);
    assert.equal(res.status, 200, brief(res));
    assert.deepEqual(res.body.items, []);
    assert.equal(res.body.next_cursor, null);
    assertSummary(res.body.summary, ZERO);
  });
});

describe('a lead ledger paginates over its own entries (D7)', () => {
  test('A9 D7: limit=1 walks each Music lead entry once, with the lead summary on every page', async () => {
    const expected = m.of(LEADS.leadMusic);
    const { items, summaries } = await ledgerPages(w.users.leadMusic.token, w.org.id, 1);
    assert.equal(items.length, expected.length, 'one entry per page, no page holds another event');
    assert.equal(new Set(items.map((e) => e.id)).size, items.length, 'no entry repeats');
    assert.deepEqual(keys(items), keys(expected));
    for (const s of summaries) assertSummary(s, summaryOf(expected), 'every page has the lead summary');
  });

  test('A9 D7: the pages come oldest first, as on the owner ledger', async () => {
    const mine = await ledgerPages(w.users.leadToronto.token, w.org.id, 2);
    const all = await ledgerPages(w.owner.token, w.org.id, 100);
    const ids = new Set(mine.items.map((e) => e.id));
    assert.deepEqual(mine.items.map((e) => e.id), all.items.filter((e) => ids.has(e.id)).map((e) => e.id));
  });

  test('D7: a cursor from the owner ledger is not accepted on a lead ledger page', async () => {
    const first = await getLedger(w.owner.token, w.org.id, 'limit=1');
    assert.equal(first.status, 200, brief(first));
    assert.ok(first.body.next_cursor, 'the owner ledger has a second page');
    const res = await getLedger(w.users.leadMusic.token, w.org.id, `limit=1&cursor=${encodeURIComponent(first.body.next_cursor)}`);
    if (res.status === 200) {
      // Accepting it is allowed only if the page still holds nothing the lead may not see.
      const allowed = new Set(m.of(LEADS.leadMusic).map((e) => e.order_id));
      assert.ok(res.body.items.every((e) => allowed.has(e.order_id)), 'no other entry leaks through a cursor');
      assertSummary(res.body.summary, summaryOf(m.of(LEADS.leadMusic)));
    } else {
      expectError(res, 400, 'validation_error');
    }
  });
});

describe('who may not read the ledger', () => {
  for (const who of NON_LEADS) {
    test(`A9: ${who}, who leads nothing, gets 403`, async () => {
      expectError(await getLedger(w.users[who].token, w.org.id), 403, 'forbidden');
    });
  }

  test('cross-tenant: the owner of another org gets 404', async () => {
    expectError(await getLedger(w.other.owner.token, w.org.id), 404, 'not_found');
  });
});

describe('a lead removed from their team (A9, A12)', () => {
  test('A9: the lead of Music removed from Music gets 403 on the ledger', async () => {
    const v = await teamWorld({ tickets: 1 });
    const before = await getLedger(v.users.leadMusic.token, v.org.id);
    assert.equal(before.status, 200, brief(before));
    await mustRemoveFromTeam(v.owner.token, v.org.id, v.teams.music.id, v.users.leadMusic.id);
    expectError(await getLedger(v.users.leadMusic.token, v.org.id), 403, 'forbidden');
  });

  test('A9: the lead of Ottawa removed from Ottawa, still a member of Music, gets 403', async () => {
    const v = await teamWorld({ tickets: 1 });
    await mustRemoveFromTeam(v.owner.token, v.org.id, v.teams.ottawa.id, v.users.leadOttawaMemberMusic.id);
    expectError(await getLedger(v.users.leadOttawaMemberMusic.token, v.org.id), 403, 'forbidden');
  });
});

describe('overlapping lead roles', () => {
  test('A9: the Music lead also made lead of Jazz sees each Jazz entry once and the same totals', async () => {
    const v = await teamWorld({ tickets: 2 });
    const lead = v.users.leadMusic;
    await mustRefund(v.owner.token, v, v.events.jazz.order, [v.events.jazz.tickets[0].id]);
    const before = await ledgerPages(lead.token, v.org.id);
    await mustAddTeamMember(v.owner.token, v.org.id, v.teams.jazz.id, lead.id, 'lead');
    const after = await ledgerPages(lead.token, v.org.id);
    assert.equal(new Set(after.items.map((e) => e.id)).size, after.items.length, 'no entry repeats');
    assert.deepEqual(after.items.map((e) => e.id).sort(), before.items.map((e) => e.id).sort(), 'the same entries');
    const jazzOrder = v.events.jazz.order.id;
    assert.equal(after.items.filter((e) => e.order_id === jazzOrder && e.type === 'payment').length, 1, 'the Jazz payment once');
    assert.equal(after.items.filter((e) => e.order_id === jazzOrder && e.type === 'refund').length, 1, 'the Jazz refund once');
    assertSummary(after.summaries.at(-1), before.summaries.at(-1), 'the same totals');
    assertSummary(after.summaries.at(-1), summaryOf(after.items), 'the summary adds up the entries');
  });
});
