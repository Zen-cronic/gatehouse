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

// Each hash occupies one libuv worker thread and 19 MiB while it runs. At
// most this many run at once; the rest wait in line. A burst of logins then
// cannot take every worker thread (DNS lookups and file reads share the
// pool) or a large amount of memory.
const MAX_CONCURRENT_HASHES = 4;

let running = 0;
const waiting: Array<() => void> = [];

async function withHashSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_HASHES) {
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

let dummyHash: Promise<string> | undefined;

/**
 * Checks a password against a stored hash. With `stored` null (no such
 * account) it still does one full hash against a throwaway value and
 * returns false, so a login takes the same time whether or not the email
 * exists.
 */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (stored === null) {
    dummyHash ??= hashPassword(randomBytes(24).toString('base64'));
    await verifyAgainst(password, await dummyHash);
    return false;
  }
  return verifyAgainst(password, stored);
}
