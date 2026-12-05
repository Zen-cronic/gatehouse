// Regression: an empty q is no filter, so it shares the unfiltered cursor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief } from '../helpers/api.mjs';
import { guestRow, HEADER, importCsv, listAttendees, setupDoor, toCsv } from '../helpers/door.mjs';

test('q= and no q share one cursor binding', async () => {
  const ctx = await setupDoor();
  const rows = [guestRow('Petra Valdivia'), guestRow('Osric Fairweather'), guestRow('Nadia Kowalczyk')];
  assert.equal((await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, ...rows]))).status, 200);
  const first = await listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, '?limit=1');
  const cursor = encodeURIComponent(first.body.next_cursor);
  const withEmpty = await listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, `?q=&limit=1&cursor=${cursor}`);
  assert.equal(withEmpty.status, 200, brief(withEmpty));
  assert.equal(withEmpty.body.items[0].holder_name, 'Osric Fairweather');
  const back = await listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, `?limit=1&cursor=${encodeURIComponent(withEmpty.body.next_cursor)}`);
  assert.equal(back.status, 200, brief(back));
  assert.equal(back.body.items[0].holder_name, 'Nadia Kowalczyk');
});
