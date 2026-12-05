import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

// Password hashing with argon2id from node:crypto, at the OWASP minimum
// (19 MiB of memory, 2 passes, 1 lane). Hashes are stored in the standard
// PHC string form, so the parameters travel with each hash and can be raised
// later without breaking old ones.

const MEMORY_KIB = 19_456;
const PASSES = 2;
const PARALLELISM = 1;
const SALT_BYTES = 16;
const TAG_BYTES = 32;

//
// This file imports nothing but node:crypto so that a test can load it directly.

// Each hash occupies one libuv worker thread and 19 MiB while it runs. At
// most this many run at once; the rest wait in line. A burst of logins then
// cannot take every worker thread (DNS lookups and file reads share the
// pool) or a large amount of memory.
const MAX_CONCURRENT_HASHES = 4;

// The line itself has an end, so a flood cannot pile up work and memory
// without limit. It is far longer than any real burst: 100 logins arriving
// together all get served. This protects the server when it is overloaded;
// it is not a rate limit on any caller.
const MAX_WAITING_HASHES = 500;

// Roughly how long one hash takes, for the Retry-After of a refused request.
const SECONDS_PER_HASH = 0.05;

/** The line of waiting hashes is full. The route answers 429 with `retryAfterSeconds`. */
export class HashQueueFullError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Too many password checks are waiting');
    this.name = 'HashQueueFullError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

let running = 0;
const waiting: Array<() => void> = [];

async function withHashSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_HASHES) {
    if (waiting.length >= MAX_WAITING_HASHES) {
      // About how long the line takes to drain.
      throw new HashQueueFullError(Math.ceil((waiting.length * SECONDS_PER_HASH) / MAX_CONCURRENT_HASHES));
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running += 1;
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    // Hand the slot straight to the next in line, or free it.
    if (next) next();
    else running -= 1;
  }
}

interface Argon2Settings {
  memory: number;
  passes: number;
  parallelism: number;
}

function derive(password: string, salt: Buffer, settings: Argon2Settings, tagLength: number): Promise<Buffer> {
  return withHashSlot(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        argon2(
          'argon2id',
          {
            message: Buffer.from(password, 'utf8'),
            nonce: salt,
            memory: settings.memory,
            passes: settings.passes,
            parallelism: settings.parallelism,
            tagLength,
          },
          (err, key) => (err ? reject(err) : resolve(Buffer.from(key))),
        );
      }),
  );
}

function encode(value: Buffer): string {
  return value.toString('base64').replace(/=+$/, '');
}

/** Returns the PHC string to store, with a fresh random salt. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const tag = await derive(password, salt, { memory: MEMORY_KIB, passes: PASSES, parallelism: PARALLELISM }, TAG_BYTES);
  return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${encode(salt)}$${encode(tag)}`;
}

const PHC_PATTERN = /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{11,64})\$([A-Za-z0-9+/]{22,128})$/;

async function verifyAgainst(password: string, stored: string): Promise<boolean> {
  const match = PHC_PATTERN.exec(stored);
  if (!match) return false;
  const [, memory, passes, parallelism, salt, tag] = match;
  const expected = Buffer.from(tag as string, 'base64');
  const actual = await derive(
    password,
    Buffer.from(salt as string, 'base64'),
    { memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism) },
    expected.length,
  );
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

let dummyHash: string | undefined;

/**
 * Run once at startup, before the server listens. It makes the throwaway
 * hash that logins for unknown emails are checked against, so the very
 * first such login costs one hash like every other login. It also fails
 * the start on a Node version without argon2 (before 24.7), instead of
 * failing the first registration.
 */
export async function preparePasswordHashing(): Promise<void> {
  if (typeof argon2 !== 'function') throw new Error('This Node version has no crypto.argon2; Node 24.7 or later is required');
  dummyHash ??= await hashPassword(randomBytes(24).toString('base64'));
}

/**
 * Checks a password against a stored hash. With `stored` null (no such
 * account) it still does one full hash against a throwaway value and
 * returns false, so a login takes the same time whether or not the email
 * exists.
 */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (stored === null) {
    // Only reached without the startup step in a test that skips it.
    if (dummyHash === undefined) await preparePasswordHashing();
    await verifyAgainst(password, dummyHash as string);
    return false;
  }
  return verifyAgainst(password, stored);
}
