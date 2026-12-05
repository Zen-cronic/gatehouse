// Regression: password hashing costs the same for a known and an unknown
// email from the first request on, and the line of waiting hashes has an end.
// Unit-style: the number of hashes and the length of the line are not
// visible over HTTP, and filling the line of a shared server would make
// other tests fail. The hash function is replaced by a counting stand-in
// before the module under test is loaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { readFileSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';

let calls = 0;
let hold = false;
const held = [];

crypto.argon2 = (algorithm, options, callback) => {
  calls += 1;
  const finish = () => {
    const tag = crypto.createHash('sha512').update(options.message).update(options.nonce).digest().subarray(0, options.tagLength);
    callback(null, tag);
  };
  if (hold) held.push(finish);
  else setImmediate(finish);
};
syncBuiltinESMExports();

const passwords = await import('../../src/modules/auth/passwords.ts');

test('F32: after startup, the first unknown email costs one hash, like a known one', async () => {
  // What the server does before it listens.
  await passwords.preparePasswordHashing?.();
  const stored = await passwords.hashPassword('correct horse battery');
  calls = 0;
  assert.equal(await passwords.verifyPassword('some guess', null), false);
  assert.equal(calls, 1, 'an unknown email cost more than one hash');
  calls = 0;
  assert.equal(await passwords.verifyPassword('some guess', stored), false);
  assert.equal(calls, 1);
  calls = 0;
  assert.equal(await passwords.verifyPassword('correct horse battery', stored), true);
  assert.equal(calls, 1);
});

test('overload: the line of waiting hashes is capped, and a full line refuses at once', async () => {
  hold = true;
  const accepted = [];
  // 4 run at once and 500 may wait.
  for (let i = 0; i < 504; i += 1) accepted.push(passwords.hashPassword(`password number ${i}`));
  const extra = passwords.hashPassword('one too many').then(
    () => 'accepted',
    (err) => err,
  );
  const outcome = await Promise.race([extra, tick().then(() => tick()).then(() => 'still waiting')]);
  assert.ok(outcome instanceof Error, `the 505th hash was ${outcome}`);
  assert.equal(outcome.name, 'HashQueueFullError');
  assert.ok(Number.isInteger(outcome.retryAfterSeconds) && outcome.retryAfterSeconds >= 1);

  // The line drains and takes new work again.
  hold = false;
  for (const finish of held.splice(0)) finish();
  const hashes = await Promise.all(accepted);
  assert.equal(hashes.length, 504);
  assert.match(await passwords.hashPassword('after the burst'), /^\$argon2id\$/);
});

test('engines: package.json asks for a Node version that has the hash function', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const match = /^>=24\.(\d+)\.(\d+) <25$/.exec(pkg.engines.node);
  assert.ok(match, `engines.node is ${pkg.engines.node}`);
  // crypto.argon2 arrived in Node 24.7.
  assert.ok(Number(match[1]) >= 7, `engines.node is ${pkg.engines.node}`);
  const image = /^FROM node:(\d+)-alpine/m.exec(readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8'));
  assert.equal(image?.[1], '24');
});
