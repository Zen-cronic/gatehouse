// Regression: team create, move and delete in one org do not hold up the
// org's other writes. Every tree write takes the org's tree lock exclusively
// and every other org write takes it shared, and the database grants that
// lock in arrival order. With many tree writes waiting in the database, an
// event edit waited behind all of them, and each waiting write held a
// database connection. Tree writes of one org now wait in the API, one at a
// time, so an ordinary write waits for at most the one that is running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { setupPublishedEvent } from '../helpers/fixtures.mjs';

const WRITERS = 20;
const RUN_MS = 4000;
const EDIT_MEDIAN_LIMIT_MS = 75;

test('20 clients creating, moving and deleting teams: an event edit in the same org keeps a median under 75 ms', async () => {
  const w = await setupPublishedEvent({ quantity: 10 });
  const token = w.owner.token;
  const teams = `/api/orgs/${w.org.id}/teams`;
  const parents = [];
  for (const name of ['North', 'South', 'East', 'West']) {
    const res = await api('POST', teams, { token, body: { name } });
    assert.equal(res.status, 201, brief(res));
    parents.push(res.body.team.id);
  }
  const pick = () => parents[Math.floor(Math.random() * parents.length)];

  let stop = false;
  const writes = [];
  const unexpected = [];
  async function timed(want, request) {
    const started = performance.now();
    const res = await request;
    writes.push(performance.now() - started);
    if (res.status !== want) unexpected.push(brief(res));
    return res;
  }
  const writers = Array.from({ length: WRITERS }, async () => {
    while (!stop) {
      const made = await timed(201, api('POST', teams, { token, body: { name: 'Pop-up Crew', parent_team_id: pick() } }));
      if (made.status !== 201) continue;
      const id = made.body.team.id;
      await timed(200, api('PATCH', `${teams}/${id}`, { token, body: { parent_team_id: pick() } }));
      await timed(204, api('DELETE', `${teams}/${id}`, { token }));
    }
  });

  await sleep(300);
  const edits = [];
  const until = Date.now() + RUN_MS;
  for (let n = 1; Date.now() < until; n += 1) {
    const started = performance.now();
    const res = await api('PATCH', `/api/orgs/${w.org.id}/events/${w.event.id}`, { token, body: { description: `Running order, edit ${n}` } });
    edits.push(performance.now() - started);
    if (res.status !== 200) unexpected.push(brief(res));
    await sleep(50);
  }
  stop = true;
  await Promise.all(writers);

  const at = (values, q) => Math.round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]);
  assert.deepEqual(unexpected, [], 'every team write and every event edit got its normal answer');
  assert.ok(writes.length > WRITERS * 3, `the tree was not busy: ${writes.length} team writes`);
  const left = await api('GET', `${teams}?limit=100`, { token });
  assert.equal(left.status, 200, brief(left));
  assert.equal(left.body.items.length, parents.length, 'every pop-up team was deleted again');
  assert.ok(
    at(edits, 0.5) < EDIT_MEDIAN_LIMIT_MS,
    `event edit median ${at(edits, 0.5)} ms, p95 ${at(edits, 0.95)} ms over ${edits.length}, during ${writes.length} team writes (p95 ${at(writes, 0.95)} ms)`,
  );
});
