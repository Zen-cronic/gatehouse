import { getPool, Tx } from './pool';

const RETRYABLE = new Set(['40P01', '40001']);

export function pgErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

/** True for a unique violation, optionally on one named constraint or index. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  if (pgErrorCode(err) !== '23505') return false;
  return constraint === undefined || (err as { constraint?: string }).constraint === constraint;
}

export interface TransactionOptions {
  /** Total tries when the database reports a deadlock or a serialization failure. Default 6. */
  maxAttempts?: number;
  isolation?: 'read committed' | 'repeatable read' | 'serializable';
}

const ISOLATION_SQL = {
  'read committed': 'BEGIN ISOLATION LEVEL READ COMMITTED',
  'repeatable read': 'BEGIN ISOLATION LEVEL REPEATABLE READ',
  serializable: 'BEGIN ISOLATION LEVEL SERIALIZABLE',
} as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs `fn` in one database transaction and commits when it returns.
 * Any throw rolls everything back. A deadlock (40P01) or a serialization
 * failure (40001) rolls back and runs `fn` again from the start, so `fn`
 * must only touch the database: no HTTP calls, no in-memory side effects.
 */
export async function withTransaction<T>(fn: (tx: Tx) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 6;
  const begin = options.isolation ? ISOLATION_SQL[options.isolation] : 'BEGIN';
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const client = await getPool().connect();
    let broken = false;
    let failure: unknown;
    try {
      await client.query(begin);
      const result = await fn(new Tx(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      failure = err;
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
    } finally {
      client.release(broken);
    }
    const code = pgErrorCode(failure);
    if (code !== undefined && RETRYABLE.has(code) && attempt < maxAttempts) {
      await sleep(5 * attempt + Math.random() * 20 * attempt);
      continue;
    }
    throw failure;
  }
}
