// Regression: SPEC "Invalid rows are skipped and reported ... Valid rows are
// still imported." A last record with a quote that never closes is one invalid
// row, not a reason to refuse the rows before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, uniq } from '../helpers/api.mjs';
import { allAttendees, guestRow, HEADER, importCsv, setupDoor, toCsv } from '../helpers/door.mjs';

test('an unclosed quote in the last record is a row error; earlier rows are imported', async () => {
  const ctx = await setupDoor();
  const good = guestRow('Ingeborg Tshabalala');
  const text = `${toCsv([HEADER, good])}${uniq('guest')}@example.org,"Unclosed Name,General Admission\n`;
  const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, text);
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.imported, 1);
  assert.deepEqual(res.body.errors.map((e) => e.row), [2]);
  const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
  assert.deepEqual(items.map((a) => a.holder_email), [good[0]]);
});

test('an unclosed quote in the header is still a 400', async () => {
  const ctx = await setupDoor();
  const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, 'email,"name,ticket_type\n');
  assert.equal(res.status, 400, brief(res));
});
