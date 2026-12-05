// Pagination of the attendee list: limit, cursor and their error cases.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType } from '../helpers/fixtures.mjs';
import { HEADER, brief, guestRow, importCsv, listAttendees, setupDoor, toCsv } from '../helpers/door.mjs';

describe('attendee list pagination', () => {
  let ctx;
  const total = 105;
  const page = (q) => listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, q);

  before(async () => {
    ctx = await setupDoor({ quantity: 300 });
    const rows = Array.from({ length: total }, (_, i) => guestRow(`Guest Number ${i + 1}`));
    const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, ...rows]));
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.imported, total);
  });

  test('the default limit is 50 and next_cursor points at the rest', async () => {
    const res = await page('');
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.items.length, 50);
    assert.equal(typeof res.body.next_cursor, 'string');
  });

  test('walking the cursor returns every ticket once, oldest first', async () => {
    const seen = [];
    let cursor = null;
    let pages = 0;
    do {
      const res = await page(`?limit=40${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      assert.equal(res.status, 200, brief(res));
      assert.ok(res.body.items.length <= 40);
      seen.push(...res.body.items);
      cursor = res.body.next_cursor;
      pages += 1;
    } while (cursor && pages < 10);
    assert.equal(pages, 3);
    assert.equal(seen.length, total);
    assert.equal(new Set(seen.map((a) => a.id)).size, total);
    assert.deepEqual(seen.map((a) => a.holder_name), Array.from({ length: total }, (_, i) => `Guest Number ${i + 1}`));
  });

  test('the last page has next_cursor null', async () => {
    const first = await page('?limit=100');
    assert.equal(first.body.items.length, 100);
    const last = await page(`?limit=100&cursor=${encodeURIComponent(first.body.next_cursor)}`);
    assert.equal(last.status, 200, brief(last));
    assert.equal(last.body.items.length, 5);
    assert.equal(last.body.next_cursor, null);
  });

  test('a limit over 100 is treated as 100', async () => {
    for (const limit of ['101', '1000', '99999999']) {
      const res = await page(`?limit=${limit}`);
      assert.equal(res.status, 200, brief(res));
      assert.equal(res.body.items.length, 100);
      assert.equal(typeof res.body.next_cursor, 'string');
    }
  });

  test('limit=1 returns one item', async () => {
    const res = await page('?limit=1');
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.items[0].holder_name, 'Guest Number 1');
  });

  test('a limit under 1: 400 validation_error', async () => {
    expectError(await page('?limit=0'), 400, 'validation_error');
    expectError(await page('?limit=-1'), 400, 'validation_error');
  });

  test('D8: a decimal or non-numeric limit: 400 validation_error', async () => {
    for (const limit of ['1.5', 'abc', '10abc']) {
      expectError(await page(`?limit=${limit}`), 400, 'validation_error');
    }
  });

  test('a cursor the server did not issue: 400 validation_error', async () => {
    expectError(await page('?cursor=not-a-cursor'), 400, 'validation_error');
    expectError(await page(`?cursor=${encodeURIComponent('eyJpZCI6MX0=')}`), 400, 'validation_error');
  });

  test('D7: a cursor that was changed after it was issued: 400 validation_error', async () => {
    const first = await page('?limit=2');
    const cursor = first.body.next_cursor;
    const mid = Math.floor(cursor.length / 2);
    const flipped = cursor.slice(0, mid) + (cursor[mid] === 'A' ? 'B' : 'A') + cursor.slice(mid + 1);
    expectError(await page(`?cursor=${encodeURIComponent(flipped)}`), 400, 'validation_error');
    expectError(await page(`?cursor=${encodeURIComponent(`${cursor}x`)}`), 400, 'validation_error');
  });

  test('D7: a cursor issued by another route: 400 validation_error', async () => {
    const second = await createEvent(ctx.owner.token, ctx.org.id, { title: 'Harvest Supper' });
    await createTicketType(ctx.owner.token, ctx.org.id, second.id);
    const events = await api('GET', `/api/orgs/${ctx.org.id}/events?limit=1`, { token: ctx.owner.token });
    assert.equal(events.status, 200, brief(events));
    assert.equal(typeof events.body.next_cursor, 'string');
    expectError(await page(`?cursor=${encodeURIComponent(events.body.next_cursor)}`), 400, 'validation_error');
  });

  test('D7: a cursor is bound to its list: another event or another filter is a 400, another limit is fine', async () => {
    const other = await setupDoor({ quantity: 10 });
    const rows = Array.from({ length: 3 }, (_, i) => guestRow(`Other Guest ${i + 1}`));
    await importCsv(other.owner.token, other.org.id, other.event.id, toCsv([HEADER, ...rows]));
    const theirs = await listAttendees(other.owner.token, other.org.id, other.event.id, '?limit=1');
    assert.equal(typeof theirs.body.next_cursor, 'string');
    expectError(await page(`?cursor=${encodeURIComponent(theirs.body.next_cursor)}`), 400, 'validation_error');
    const filtered = await page(`?q=${encodeURIComponent('Guest Number 10')}&limit=2`);
    const cursor = encodeURIComponent(filtered.body.next_cursor);
    expectError(await page(`?cursor=${cursor}`), 400, 'validation_error');
    expectError(await page(`?q=Guest&cursor=${cursor}`), 400, 'validation_error');
    const plain = await page('?limit=2');
    const wider = await page(`?limit=5&cursor=${encodeURIComponent(plain.body.next_cursor)}`);
    assert.equal(wider.status, 200, brief(wider));
    assert.deepEqual(wider.body.items.map((a) => a.holder_name), [3, 4, 5, 6, 7].map((n) => `Guest Number ${n}`));
  });

  test('q and limit work together', async () => {
    const res = await page(`?q=${encodeURIComponent('Guest Number 10')}&limit=3`);
    assert.equal(res.status, 200, brief(res));
    assert.deepEqual(res.body.items.map((a) => a.holder_name), ['Guest Number 10', 'Guest Number 100', 'Guest Number 101']);
    assert.equal(typeof res.body.next_cursor, 'string');
    const rest = await page(`?q=${encodeURIComponent('Guest Number 10')}&limit=3&cursor=${encodeURIComponent(res.body.next_cursor)}`);
    assert.equal(rest.status, 200, brief(rest));
    assert.deepEqual(rest.body.items.map((a) => a.holder_name), ['Guest Number 102', 'Guest Number 103', 'Guest Number 104']);
  });
});
