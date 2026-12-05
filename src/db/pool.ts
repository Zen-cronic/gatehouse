import { Pool, types } from 'pg';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { getConfig } from '../config';
import { parseInt8 } from './int8';

// bigint columns (sequence numbers, money sums, counts) arrive as JavaScript
// numbers. A value too large to be exact fails the query instead of being
// rounded (see int8.ts).
types.setTypeParser(types.builtins.INT8, parseInt8);

let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    const { db } = getConfig();
    pool = new Pool({
      host: db.host,
      port: db.port,
      user: db.user,
      database: db.database,
      password: db.password,
      max: db.poolMax,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 20_000,
      idle_in_transaction_session_timeout: 30_000,
      application_name: 'gatehouse-api',
    });
    // A connection can be lost at any time: the database closes it after a
    // timeout, an administrator ends it, the network drops, the database
    // restarts. The driver reports that as an 'error' event, and an 'error'
    // event with no listener ends the Node process. So every connection has
    // a listener for as long as it exists, whether it is idle in the pool or
    // checked out by a request:
    //   - the pool's own event covers idle connections;
    //   - the listener added to each new connection covers checked-out ones.
    // Nothing more is needed here. The statement that was running rejects, so
    // the request answers 500 or the loop logs and tries again; and the pool
    // never reuses a connection that is no longer usable, whether it is
    // released with or without an error.
    pool.on('error', () => undefined);
    pool.on('connect', (client) => {
      client.on('error', () => undefined);
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    const closing = pool;
    pool = undefined;
    await closing.end();
  }
}

interface Runner {
  query<R extends QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
}

/**
 * Something that can run SQL: the pool (`db`) or a transaction (`Tx`).
 * Always pass values as parameters ($1, $2, ...), never by string building.
 */
export class Queryable {
  constructor(private readonly runner: () => Runner) {}

  query<R extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<QueryResult<R>> {
    return this.runner().query<R>(text, params);
  }

  /** All rows. */
  async rows<R extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<R[]> {
    return (await this.query<R>(text, params)).rows;
  }

  /** The first row, or null. */
  async maybeOne<R extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<R | null> {
    return (await this.query<R>(text, params)).rows[0] ?? null;
  }

  /** The first row; throws when there is none (a programming error, answered as a 500). */
  async one<R extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<R> {
    const row = (await this.query<R>(text, params)).rows[0];
    if (!row) throw new Error('Expected a row and got none');
    return row;
  }
}

/** A transaction handle. Functions that must run inside a transaction take a `Tx`, not a `Queryable`. */
export class Tx extends Queryable {
  readonly inTransaction = true as const;
  private readonly lastSteps: Array<() => Promise<void>> = [];

  constructor(client: PoolClient) {
    super(() => client);
  }

  /**
   * Registers a step that `withTransaction` runs after the callback has
   * returned, as the last thing before COMMIT. For work that must see the
   * database clock at the end of the transaction (a waitlist promotion
   * starts its hold there). A step must only touch the database.
   */
  beforeCommit(step: () => Promise<void>): void {
    this.lastSteps.push(step);
  }

  /** Runs the registered steps, in order. Called by `withTransaction` only. */
  async runBeforeCommit(): Promise<void> {
    for (let step = this.lastSteps.shift(); step; step = this.lastSteps.shift()) {
      await step();
    }
  }
}

/** Runs each statement on any free pooled connection, outside a transaction. */
export const db = new Queryable(() => getPool());
