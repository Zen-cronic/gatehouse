// Regression: team create, move and delete in one org do not hold up the
// org's other writes. Every tree write takes the org's tree lock exclusively
// and every other org write takes it shared, and the database grants that
// lock in arrival order. With every tree write waiting inside the database,
// an event edit waited behind the whole line of them, and each waiting write
// held a database connection. Tree writes of one org now wait in the API and
// at most two are in the database, so an ordinary write waits for those two.
//
// Nothing here is measured by the clock, so a slow or busy machine changes
// nothing: the writers do a fixed number of writes, and the test counts how
// many tree writes were answered while one event edit was in flight. Some
// are answered during any request, more when the machine is busy, so each
// edit is paired with the same edit sent at the same moment in another org,
// where no team is being written. The difference between the two is what
// the edit waited for the tree lock: behind the whole line that is about one
// tree write per writer (20); behind two it is two or three.
//
// On a machine so busy that the writers spend their time elsewhere, no line
// forms in front of the lock and there is nothing to tell apart: the test
// then passes without proving anything. It cannot fail because of the load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { setupPublishedEvent } from '../helpers/fixtures.mjs';

const WRITERS = 20;
const CYCLES = 6;
const EXTRA_LIMIT = 8;

test('20 clients creating, moving and deleting teams: an event edit in the same org is passed by a few tree writes, not by the whole line', async () => {
  const w = await setupPublishedEvent({ quantity: 10 });
  const quiet = await setupPublishedEvent({ quantity: 10 });
  const token = w.owner.token;
  const teams = `/api/orgs/${w.org.id}/teams`;
  const parents = [];
  for (const name of ['North', 'South', 'East', 'West']) {
    const res = await api('POST', teams, { token, body: { name } });
    assert.equal(res.status, 201, brief(res));
    parents.push(res.body.team.id);
  }
  const pick = () => parents[Math.floor(Math.random() * parents.length)];

  let answered = 0;
  let writing = WRITERS;
  const unexpected = [];
  async function treeWrite(want, request) {
    const res = await request;
    answered += 1;
    if (res.status !== want) unexpected.push(brief(res));
    return res;
  }
  const writers = Array.from({ length: WRITERS }, async () => {
    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const made = await treeWrite(201, api('POST', teams, { token, body: { name: 'Pop-up Crew', parent_team_id: pick() } }));
      if (made.status !== 201) continue;
      const id = made.body.team.id;
      await treeWrite(200, api('PATCH', `${teams}/${id}`, { token, body: { parent_team_id: pick() } }));
      await treeWrite(204, api('DELETE', `${teams}/${id}`, { token }));
    }
    writing -= 1;
  });

  // How many tree writes were answered while one edit of an event was in flight.
  async function editEvent(at, n) {
    const before = answered;
    const res = await api('PATCH', `/api/orgs/${at.org.id}/events/${at.event.id}`, {
      token: at.owner.token,
      body: { description: `Running order, edit ${n}` },
    });
    if (res.status !== 200) unexpected.push(brief(res));
    return answered - before;
  }

  // Pairs of edits sent while every writer is still at work, so the line is full.
  const extra = [];
  const pairs = [];
  for (let n = 1; writing === WRITERS; n += 1) {
    const [beside, away] = await Promise.all([editEvent(w, n), editEvent(quiet, n)]);
    if (writing === WRITERS) {
      extra.push(beside - away);
      pairs.push(`${beside}/${away}`);
    }
    await sleep(10);
  }
  await Promise.all(writers);

  assert.deepEqual(unexpected, [], 'every team write and every event edit got its normal answer');
  assert.equal(answered, WRITERS * CYCLES * 3, 'every team write was answered');
  const left = await api('GET', `${teams}?limit=100`, { token });
  assert.equal(left.status, 200, brief(left));
  assert.equal(left.body.items.length, parents.length, 'every pop-up team was deleted again');
  assert.ok(extra.length >= 3, `only ${extra.length} pairs of event edits were answered while all ${WRITERS} writers were at work`);
  const sorted = [...extra].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  assert.ok(
    median <= EXTRA_LIMIT,
    `tree writes answered during an event edit, more than during the same edit in another org: median ${median} over ${extra.length} pairs (beside/away: ${pairs.join(', ')})`,
  );
});
