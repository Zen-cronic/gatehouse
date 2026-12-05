// The line in which an org's tree writes wait (T18, T21). Unit-style: the
// teams module runs every create, move and delete through this one function.
// What must hold: arrival order with two places; a waiting entry whose
// client has gone leaves without running; an error gives the place to the
// next; an org whose line is empty leaves no entry behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { inTurn, linesInUse, PLACES_IN_DATABASE } from '../../src/modules/teams/tree-write-line.ts';

const gone = () => new Error('client gone');
const never = () => new AbortController().signal;

// An entry whose work the test ends by hand.
function entry(key, log, name, signal = never()) {
  const work = Promise.withResolvers();
  const result = inTurn(key, signal, gone, () => {
    log.push(name);
    return work.promise;
  });
  result.catch(() => undefined);
  return { result, finish: (value) => work.resolve(value), fail: (err) => work.reject(err) };
}

test('two places: entries start in arrival order and at most two run at once', async () => {
  assert.equal(PLACES_IN_DATABASE, 2);
  const started = [];
  const entries = ['a', 'b', 'c', 'd', 'e'].map((name) => entry('order', started, name));
  await tick();
  assert.deepEqual(started, ['a', 'b']);
  entries[1].finish('B');
  await tick();
  assert.deepEqual(started, ['a', 'b', 'c']);
  entries[0].finish('A');
  entries[2].finish('C');
  await tick();
  assert.deepEqual(started, ['a', 'b', 'c', 'd', 'e']);
  entries[3].finish('D');
  entries[4].finish('E');
  assert.deepEqual(await Promise.all(entries.map((e) => e.result)), ['A', 'B', 'C', 'D', 'E']);
  assert.equal(linesInUse(), 0, 'the empty line left no entry');
});

test('a waiting entry whose client has gone leaves the line without running', async () => {
  const started = [];
  const client = new AbortController();
  const a = entry('gone', started, 'a');
  const b = entry('gone', started, 'b');
  const c = entry('gone', started, 'c', client.signal);
  const d = entry('gone', started, 'd');
  await tick();
  client.abort();
  await assert.rejects(c.result, /client gone/);
  a.finish();
  await tick();
  assert.deepEqual(started, ['a', 'b', 'd'], 'the place went to the next in line, not to the one that left');
  b.finish();
  d.finish();
  await Promise.all([a.result, b.result, d.result]);
  assert.equal(linesInUse(), 0);
});

test('an entry whose client was gone before it arrived does not run, even when a place is free', async () => {
  const started = [];
  const client = new AbortController();
  client.abort();
  const a = entry('early', started, 'a', client.signal);
  await assert.rejects(a.result, /client gone/);
  assert.deepEqual(started, []);
  assert.equal(linesInUse(), 0, 'it left no entry behind');
});

test('an entry whose client was gone before it had to wait does not join the line', async () => {
  const started = [];
  const client = new AbortController();
  client.abort();
  const a = entry('late', started, 'a');
  const b = entry('late', started, 'b');
  const c = entry('late', started, 'c', client.signal);
  await assert.rejects(c.result, /client gone/);
  a.finish();
  b.finish();
  await Promise.all([a.result, b.result]);
  assert.deepEqual(started, ['a', 'b']);
  assert.equal(linesInUse(), 0);
});

test('an entry that has its place runs to the end even if its client goes', async () => {
  const started = [];
  const client = new AbortController();
  const a = entry('placed', started, 'a', client.signal);
  await tick();
  client.abort();
  a.finish('done');
  assert.equal(await a.result, 'done');
  assert.equal(linesInUse(), 0);
});

test('an error inside an entry gives its place to the next', async () => {
  const started = [];
  const a = entry('error', started, 'a');
  const b = entry('error', started, 'b');
  const c = entry('error', started, 'c');
  const d = entry('error', started, 'd');
  await tick();
  a.fail(new Error('the write failed'));
  await assert.rejects(a.result, /the write failed/);
  await tick();
  assert.deepEqual(started, ['a', 'b', 'c']);
  b.fail(new Error('this one too'));
  await assert.rejects(b.result, /this one too/);
  await tick();
  assert.deepEqual(started, ['a', 'b', 'c', 'd']);
  c.finish();
  d.finish();
  await Promise.all([c.result, d.result]);
  assert.equal(linesInUse(), 0, 'no entry is left after errors');
});

test('lines of different orgs do not wait for each other, and each leaves the map when empty', async () => {
  const started = [];
  const north = [entry('north', started, 'n1'), entry('north', started, 'n2'), entry('north', started, 'n3')];
  const south = entry('south', started, 's1');
  await tick();
  assert.deepEqual(started, ['n1', 'n2', 's1']);
  assert.equal(linesInUse(), 2);
  south.finish();
  await south.result;
  assert.equal(linesInUse(), 1, 'the empty line is gone while the other is in use');
  for (const e of north) e.finish();
  await Promise.all(north.map((e) => e.result));
  assert.equal(linesInUse(), 0);
});
