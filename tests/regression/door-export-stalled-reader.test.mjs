// Regression: a client that stops reading an attendee export part way must
// cost only its own response. The server must not hold a database connection
// or transaction while it waits, so a stall longer than the database's idle
// timeout (30 seconds) must leave the API up and serving other requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL, brief } from '../helpers/api.mjs';
import { eventPath, importCsv, listAttendees, setupDoor, toCsv, HEADER } from '../helpers/door.mjs';

const ROWS = 120_000;
const LONG = 'n'.repeat(180);

test('a stalled export download does not take the API down', { timeout: 400_000 }, async () => {
  const ctx = await setupDoor({ quantity: ROWS });
  for (let batch = 0; batch < ROWS / 1000; batch += 1) {
    const rows = Array.from({ length: 1000 }, (_, i) => [`stall-${batch}-${i}-${Date.now()}@example.org`, `Guest ${LONG} ${batch}-${i}`, 'General Admission']);
    const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, ...rows]));
    assert.equal(res.status, 200, brief(res));
  }

  const url = `${BASE_URL}${eventPath(ctx.org.id, ctx.event.id)}/attendees.csv`;
  const stalled = await new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { authorization: `Bearer ${ctx.owner.token}` } }, (res) => {
      res.once('data', (first) => {
        res.pause(); // stop reading after the first chunk
        resolve({ req, res, first });
      });
    });
    req.on('error', reject);
  });
  assert.equal(stalled.res.statusCode, 200);

  await sleep(35_000);

  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200, brief(health));
  const list = await listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, '?limit=5');
  assert.equal(list.status, 200, brief(list));

  // The stalled download still finishes once its reader comes back: the
  // process that was serving it did not die in the meantime.
  const lines = await new Promise((resolve, reject) => {
    let count = 0;
    let tail = '';
    const take = (chunk) => {
      const parts = (tail + chunk.toString('latin1')).split('\r\n');
      tail = parts.pop();
      count += parts.length;
    };
    take(stalled.first);
    stalled.res.on('data', take);
    stalled.res.on('end', () => resolve(count));
    stalled.res.on('error', reject);
    stalled.res.on('aborted', () => reject(new Error('the export was cut off')));
    stalled.req.on('error', reject);
    stalled.res.resume();
  });
  assert.equal(lines, ROWS + 1, 'a header and every ticket');
});
