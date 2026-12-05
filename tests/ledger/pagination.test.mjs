// Ledger: pagination (D7, D8) and a summary that covers the whole org on every page.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, setupPublishedEvent, buyTickets, createEvent } from '../helpers/fixtures.mjs';
import { refund, getLedger, assertSummary } from '../helpers/refunds.mjs';

let s;
const created = []; // ledger entries in the order they were written: [type, order_id]

before(async () => {
  s = await setupPublishedEvent({ quantity: 30, price_cents: 1500 });
  const buyer = await registerUser();
  for (let i = 1; i <= 3; i++) {
    const { order, tickets } = await buyTickets(buyer.token, s.event.id, s.ticketType.id, i);
    created.push(['payment', order.id, order.total_cents]);
    if (i >= 2) {
      const r = await refund(s.owner.token, s.org.id, order.id, [tickets[0].id]);
      assert.equal(r.status, 201, r.text);
      created.push(['refund', order.id, 1500]);
    }
  }
});

const EXPECTED_SUMMARY = { gross_cents: 1500 * 6, refunded_cents: 3000, net_cents: 6000 };

test('R-LP1: the default page returns every entry oldest first with next_cursor null', async () => {
  const res = await getLedger(s.owner.token, s.org.id);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(Object.keys(res.body).sort(), ['items', 'next_cursor', 'summary']);
  assert.deepEqual(res.body.items.map((e) => [e.type, e.order_id, e.amount_cents]), created);
  assert.equal(res.body.next_cursor, null);
  assertSummary(res.body.summary, EXPECTED_SUMMARY);
});

test('R-LP2: limit=2 pages through every entry once, and each page has the whole-org summary', async () => {
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const q = `limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await getLedger(s.owner.token, s.org.id, q);
    assert.equal(res.status, 200, res.text);
    assert.ok(res.body.items.length <= 2);
    assertSummary(res.body.summary, EXPECTED_SUMMARY, `summary on page ${pages + 1}`);
    seen.push(...res.body.items);
    cursor = res.body.next_cursor;
    pages++;
  } while (cursor && pages < 10);
  assert.equal(pages, 3);
  assert.deepEqual(seen.map((e) => [e.type, e.order_id, e.amount_cents]), created);
  assert.equal(new Set(seen.map((e) => e.id)).size, seen.length, 'no entry repeats');
});

test('R-LP3 D8: a limit over 100 is treated as 100', async () => {
  const res = await getLedger(s.owner.token, s.org.id, 'limit=1000');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.items.length, created.length);
});

test('R-LP4 D8: a limit under 1, decimal or not a number returns 400 validation_error', async (t) => {
  for (const bad of ['0', '-1', '1.5', 'ten']) {
    await t.test(`limit=${bad}`, async () => {
      expectError(await getLedger(s.owner.token, s.org.id, `limit=${bad}`), 400, 'validation_error');
    });
  }
});

test('R-LP5 D7: a cursor the server did not issue returns 400 validation_error', async (t) => {
  for (const bad of ['abc', 'eyJpZCI6MX0', '0']) {
    await t.test(`cursor=${bad}`, async () => {
      expectError(await getLedger(s.owner.token, s.org.id, `cursor=${bad}`), 400, 'validation_error');
    });
  }
});

test('R-LP6 D7: a tampered cursor returns 400 validation_error', async () => {
  const page = await getLedger(s.owner.token, s.org.id, 'limit=1');
  assert.ok(page.body.next_cursor, 'first page has a cursor');
  const c = page.body.next_cursor;
  const last = c.at(-1) === 'A' ? 'B' : 'A';
  const tampered = c.slice(0, -1) + last;
  expectError(await getLedger(s.owner.token, s.org.id, `cursor=${encodeURIComponent(tampered)}`), 400, 'validation_error');
});

test('R-LP7 D7: a cursor issued by another route returns 400 validation_error', async () => {
  await createEvent(s.owner.token, s.org.id);
  const page = await api('GET', `/api/orgs/${s.org.id}/events?limit=1`, { token: s.owner.token });
  assert.equal(page.status, 200, page.text);
  assert.ok(page.body.next_cursor, 'the events list issued a cursor');
  const res = await getLedger(s.owner.token, s.org.id, `cursor=${encodeURIComponent(page.body.next_cursor)}`);
  expectError(res, 400, 'validation_error');
});

test('R-LP8: unknown query parameters are ignored (D2)', async () => {
  const res = await getLedger(s.owner.token, s.org.id, 'colour=blue');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.items.length, created.length);
});
