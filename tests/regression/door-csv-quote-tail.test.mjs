// Regression: text after a closing quote makes the row invalid; it is never
// glued onto the value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq, brief } from '../helpers/api.mjs';
import { allAttendees, importCsv, setupDoor } from '../helpers/door.mjs';

test('a quoted cell followed by more text is a row error, not a changed name', async () => {
  const ctx = await setupDoor();
  const bad = `${uniq('guest')}@example.org`;
  const good = `${uniq('guest')}@example.org`;
  const text = `email,name,ticket_type\n${bad},"Lee"extra,General Admission\n${good},"Mira Solberg",General Admission\n`;
  const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, text);
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.imported, 1);
  assert.deepEqual(res.body.errors.map((e) => e.row), [1]);
  const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
  assert.deepEqual(items.map((a) => a.holder_email), [good]);
});
