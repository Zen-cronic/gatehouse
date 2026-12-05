// Regression (G19): exports hold their CSV in memory until it is sent, so at
// most 8 run at once per process and 2 per org. With an org's 2 slots held by
// stalled downloads, a third export is refused at once with 429 and
// Retry-After, other requests still answer, and once the stalled downloads
// have made no progress for 60 seconds they are dropped and exports work
// again. The per-org cap is what this file exercises, so it never takes the
// slots that other test files running beside it need.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL, brief, expectError } from '../helpers/api.mjs';
import { eventPath, HEADER, importCsv, listAttendees, setupDoor, toCsv } from '../helpers/door.mjs';

const SLOTS = 2; // per org
// Large enough (about 26 MB) that the socket buffers between client and
// server cannot take it all, so the download really stalls in the server.
const ROWS = 120_000;
const LONG = 'n'.repeat(180);

function stalledDownload(path, token) {
  const { hostname, port } = new URL(BASE_URL);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port || 80), hostname);
    socket.on('data', () => {
      if (!socket.isPaused()) {
        socket.pause(); // read one chunk, then stop reading
        resolve({ socket });
      }
    });
    socket.on('error', () => undefined);
    socket.setTimeout(10_000, () => reject(new Error('no answer to the export')));
    socket.write(`GET ${path} HTTP/1.1\r\nHost: ${hostname}\r\nAuthorization: Bearer ${token}\r\n\r\n`);
  });
}

test('G19: an export past the per-org cap is a 429, and stalled downloads are dropped after 60 s', { timeout: 300_000 }, async () => {
  const ctx = await setupDoor({ quantity: ROWS });
  for (let batch = 0; batch < ROWS / 1000; batch += 1) {
    const rows = Array.from({ length: 1000 }, (_, i) => [`slot-${batch}-${i}-${Date.now()}@example.org`, `Guest ${LONG} ${batch}-${i}`, 'General Admission']);
    const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, ...rows]));
    assert.equal(res.status, 200, brief(res));
  }
  const path = `${eventPath(ctx.org.id, ctx.event.id)}/attendees.csv`;

  const stalled = [];
  for (let i = 0; i < SLOTS; i += 1) stalled.push(await stalledDownload(path, ctx.owner.token));
  await sleep(1000);

  const extra = await api('GET', path, { token: ctx.owner.token });
  expectError(extra, 429, 'rate_limited');
  assert.ok(Number(extra.headers.get('retry-after')) >= 1, 'Retry-After is set');

  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200, brief(health));
  const list = await listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, '?limit=5');
  assert.equal(list.status, 200, brief(list));

  // No progress for 60 seconds: the server drops the stalled downloads and
  // frees their slots, so the org can export again.
  await sleep(66_000);
  const again = await api('GET', path, { token: ctx.owner.token });
  assert.equal(again.status, 200, brief(again));
  for (const s of stalled) s.socket.destroy();
});
