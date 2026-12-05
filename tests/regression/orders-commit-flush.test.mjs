// Regression (E11): order creation commits without waiting for the disk, so
// that the ticket type's row lock is free for the next order at once, and
// then waits for the disk before it answers. These tests pin the two halves
// of that promise:
//
//   - nothing is answered before the wait for the disk is over, and a
//     failure of that wait is an error, never a success, and never a second
//     run of the work;
//   - only the order-creating transaction ends this way. Payments, refunds
//     and every other transaction wait for the disk inside COMMIT, as before.
//
// The steps of a transaction live in src/db/transaction.ts, which has no
// imports at run time, so they run here against a connection that records
// what it is sent. The second half is checked on the source: which files
// ask for the other way to commit, and that nothing else touches the
// setting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setImmediate as tick } from 'node:timers/promises';
import {
  beginStatement,
  DurabilityNotConfirmed,
  FLUSH_RETRIES,
  FLUSH_SQL,
  RELAX_COMMIT_SQL,
  runTransaction,
  transactionRunner,
} from '../../src/db/transaction.ts';
import { ORDER_CREATION_COMMIT, ORDER_SURVIVED_SQL, orderCreationCommit, orderSurvived } from '../../src/modules/orders/commit.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * A connection that records every statement. `on` maps a statement to what
 * it should do instead of succeeding: throw an error, or wait for a promise.
 */
function recordingClient(on = {}) {
  const client = {
    statements: [],
    released: [],
    params: [],
    async query(text, params) {
      client.statements.push(text);
      client.params.push(params);
      const behaviour = on[text];
      if (behaviour instanceof Error) throw behaviour;
      // A function answers the statement itself (the rows a read returns).
      if (typeof behaviour === 'function') return behaviour(params);
      if (behaviour) await behaviour;
      return { rows: [] };
    },
    release(discard) {
      client.released.push(discard === true);
    },
  };
  return client;
}

function pgError(code) {
  return Object.assign(new Error(`database error ${code}`), { code });
}

const noPause = async () => undefined;

test('commit: a transaction waits for the disk inside COMMIT unless it asks otherwise', async () => {
  const client = recordingClient();
  const result = await runTransaction(async () => client, async (c) => {
    await c.query('the work');
    return 'done';
  });
  assert.equal(result, 'done');
  assert.deepEqual(client.statements, ['BEGIN', 'the work', 'COMMIT']);
  assert.deepEqual(client.released, [false]);
  assert.equal(beginStatement(), 'BEGIN');
  assert.equal(beginStatement({ isolation: 'repeatable read' }), 'BEGIN ISOLATION LEVEL REPEATABLE READ');
  assert.equal(beginStatement({ flush: 'at-commit' }), 'BEGIN');
});

test('commit: after-commit relaxes this transaction only, commits, then waits for the disk on the same connection', async () => {
  const client = recordingClient();
  const result = await runTransaction(async () => client, async (c) => {
    await c.query('the work');
    return 'done';
  }, { flush: 'after-commit' });
  assert.equal(result, 'done');
  assert.deepEqual(client.statements, [
    'BEGIN; SET LOCAL synchronous_commit = off',
    'the work',
    'COMMIT',
    "SELECT pg_logical_emit_message(false, 'gatehouse', '', true)",
  ]);
  assert.deepEqual(client.released, [false]);
  // SET LOCAL ends with the transaction, so the pooled connection goes back
  // with the default and the next transaction on it, a payment for example,
  // waits for the disk inside its COMMIT again.
  assert.equal(RELAX_COMMIT_SQL, 'SET LOCAL synchronous_commit = off');
  // Not part of a transaction (false), and it waits for the disk (true).
  assert.equal(FLUSH_SQL, "SELECT pg_logical_emit_message(false, 'gatehouse', '', true)");
  assert.equal(
    beginStatement({ flush: 'after-commit', isolation: 'serializable' }),
    'BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL synchronous_commit = off',
  );
});

test('commit: nothing is returned to the caller before the wait for the disk is over', async () => {
  let diskDone;
  const disk = new Promise((resolve) => {
    diskDone = resolve;
  });
  const client = recordingClient({ [FLUSH_SQL]: disk });
  let answered = false;
  const pending = runTransaction(async () => client, async () => 'the order', { flush: 'after-commit' }).then((value) => {
    answered = true;
    return value;
  });
  for (let i = 0; i < 20; i += 1) await tick();
  // The transaction is committed and the wait has started, but the caller has nothing yet.
  assert.deepEqual(client.statements.slice(-2), ['COMMIT', FLUSH_SQL]);
  assert.equal(answered, false, 'the result was returned before the disk had the commit');
  assert.deepEqual(client.released, [], 'the connection is still in use by the wait');
  diskDone();
  assert.equal(await pending, 'the order');
  assert.equal(answered, true);
  assert.deepEqual(client.released, [false]);
});

/** Hands out the given connections in turn; counts how many were asked for. */
function connections(...clients) {
  let next = 0;
  const connect = async () => {
    const client = clients[next];
    next += 1;
    if (client instanceof Error) throw client;
    assert.ok(client, 'no more connections were expected');
    return client;
  };
  connect.asked = () => next;
  return connect;
}

test('commit: a wait for the disk that fails once after COMMIT is retried on a fresh connection and the order is answered', async () => {
  // The review's case: COMMIT succeeds, the wait is cancelled (57014 is the
  // statement timeout), the database stays up. 40P01 is a code the helper
  // retries when it comes from the work itself; here it must not rerun it.
  for (const failure of [pgError('57014'), new Error('Connection terminated unexpectedly'), pgError('57P01'), pgError('40P01')]) {
    const first = recordingClient({ [FLUSH_SQL]: failure });
    const fresh = recordingClient();
    const connect = connections(first, fresh);
    let runs = 0;
    const result = await runTransaction(
      connect,
      async () => {
        runs += 1;
        return { status: 201, body: 'the stored order' };
      },
      { flush: 'after-commit' },
      noPause,
    );
    assert.deepEqual(result, { status: 201, body: 'the stored order' }, 'the answer is the order, not an error');
    assert.equal(runs, 1, 'the work ran once');
    assert.deepEqual(first.statements, ['BEGIN; SET LOCAL synchronous_commit = off', 'COMMIT', FLUSH_SQL], 'no ROLLBACK after a COMMIT that succeeded');
    assert.deepEqual(first.released, [true], 'the connection whose wait failed is not reused');
    assert.deepEqual(fresh.statements, [FLUSH_SQL], 'the wait was repeated on a fresh connection, and only the wait');
    assert.deepEqual(fresh.released, [false]);
    assert.equal(connect.asked(), 2);
  }
});

test('commit: the wait is retried a bounded number of times, also past a pool that has no connection to give', async () => {
  const failure = pgError('57014');
  const first = recordingClient({ [FLUSH_SQL]: failure });
  const second = recordingClient({ [FLUSH_SQL]: failure });
  const third = recordingClient();
  const connect = connections(first, second, new Error('timeout exceeded when trying to connect'), third);
  const result = await runTransaction(connect, async () => 'the stored order', { flush: 'after-commit' }, noPause);
  assert.equal(result, 'the stored order');
  assert.deepEqual(second.released, [true]);
  assert.deepEqual(third.statements, [FLUSH_SQL]);
  assert.equal(connect.asked(), 1 + FLUSH_RETRIES);
});

test('commit: when the disk cannot be confirmed at all the caller is told so, and the work is still not run again', async () => {
  const failure = pgError('57014');
  const first = recordingClient({ [FLUSH_SQL]: failure });
  const others = Array.from({ length: FLUSH_RETRIES }, () => recordingClient({ [FLUSH_SQL]: failure }));
  const connect = connections(first, ...others);
  let runs = 0;
  await assert.rejects(
    runTransaction(
      connect,
      async () => {
        runs += 1;
        return 'the stored order';
      },
      { flush: 'after-commit' },
      noPause,
    ),
    (err) => err instanceof DurabilityNotConfirmed && err.cause === failure,
  );
  assert.equal(runs, 1);
  assert.equal(connect.asked(), 1 + FLUSH_RETRIES, 'no more tries than the bound');
  for (const client of others) {
    assert.deepEqual(client.statements, [FLUSH_SQL]);
    assert.deepEqual(client.released, [true]);
  }
  // Checkout turns exactly this into a 503 that may be repeated, never a 500:
  // the order and its key are committed, and the same request returns it.
  assert.match(source('src/http/errors.ts'), /export function serviceUnavailable\([^)]*\): AppError \{\s*return new AppError\(503, 'service_unavailable',/);
  assert.match(source('src/modules/orders/checkout.ts'), /if \(err instanceof DurabilityNotConfirmed\) throw serviceUnavailable\(\);/);
});

const KEY = { userId: 'user-1', key: 'key-1' };
const CREATED = { status: 201, body: { order: { id: 'order-1', status: 'pending' }, tickets: [] } };

test('commit: after a recovery that lost the order, a wait that succeeds on a fresh connection must not answer 201', async () => {
  // The database crashes after the asynchronous COMMIT and before the wait:
  // the wait on the transaction's connection fails. After recovery a fresh
  // connection's wait succeeds, but recovery discarded the order and its
  // key, so the read-back finds nothing.
  const first = recordingClient({ [FLUSH_SQL]: new Error('Connection terminated unexpectedly') });
  const recovered = recordingClient({ [ORDER_SURVIVED_SQL]: () => ({ rows: [] }) });
  const connect = connections(first, recovered);
  let runs = 0;
  let answered;
  await assert.rejects(
    runTransaction(
      connect,
      async () => {
        runs += 1;
        return CREATED;
      },
      orderCreationCommit(KEY),
      noPause,
    ).then((value) => {
      answered = value;
      return value;
    }),
    (err) => err instanceof DurabilityNotConfirmed,
  );
  assert.equal(answered, undefined, 'the 201 was returned for an order that does not exist');
  assert.equal(runs, 1, 'the work is not run again');
  assert.deepEqual(recovered.statements, [FLUSH_SQL, ORDER_SURVIVED_SQL], 'the wait, then the read-back, on the same fresh connection');
  assert.deepEqual(recovered.params[1], ['user-1', 'key-1', 'order-1'], 'the exact order and key');
  assert.equal(connect.asked(), 2, 'a lost order is final: no further try');
});

test('commit: after a failed wait with no crash, the order and its key are read back and the 201 is answered', async () => {
  const first = recordingClient({ [FLUSH_SQL]: pgError('57014') });
  const fresh = recordingClient({ [ORDER_SURVIVED_SQL]: () => ({ rows: [{ '?column?': 1 }] }) });
  const result = await runTransaction(connections(first, fresh), async () => CREATED, orderCreationCommit(KEY), noPause);
  assert.deepEqual(result, CREATED);
  assert.deepEqual(fresh.statements, [FLUSH_SQL, ORDER_SURVIVED_SQL]);
  assert.deepEqual(fresh.released, [false]);
});

test('commit: a read-back that fails is one failed try, and the next fresh connection decides', async () => {
  const first = recordingClient({ [FLUSH_SQL]: pgError('57014') });
  const broken = recordingClient({ [ORDER_SURVIVED_SQL]: new Error('Connection terminated unexpectedly') });
  const fresh = recordingClient({ [ORDER_SURVIVED_SQL]: () => ({ rows: [{}] }) });
  const result = await runTransaction(connections(first, broken, fresh), async () => CREATED, orderCreationCommit(KEY), noPause);
  assert.deepEqual(result, CREATED);
  assert.deepEqual(broken.released, [true]);
});

test('commit: the read-back asks for the exact order and its stored answer, and trusts nothing else', async () => {
  const asked = [];
  const query = (rows) => async (text, params) => {
    asked.push([text, params]);
    return { rows };
  };
  assert.equal(await orderSurvived(query([{}]), KEY, CREATED), true);
  assert.deepEqual(asked, [[ORDER_SURVIVED_SQL, ['user-1', 'key-1', 'order-1']]]);
  assert.equal(await orderSurvived(query([]), KEY, CREATED), false, 'no row: the order or its key is gone');
  // A result that names no order cannot be confirmed, and nothing is asked.
  asked.length = 0;
  for (const result of [undefined, null, {}, { status: 201, body: {} }, { status: 201, body: { order: {} } }]) {
    assert.equal(await orderSurvived(query([{}]), KEY, result), false);
  }
  assert.deepEqual(asked, []);
  // The key with a stored answer, joined to the order row it is for.
  assert.match(ORDER_SURVIVED_SQL, /FROM idempotency_keys k\s+JOIN orders o ON o\.id = k\.resource_id/);
  assert.match(ORDER_SURVIVED_SQL, /k\.user_id = \$1 AND k\.operation = 'order' AND k\.key = \$2/);
  assert.match(ORDER_SURVIVED_SQL, /k\.response_status IS NOT NULL AND k\.resource_id = \$3/);
  // On the ordinary path, where the wait succeeds on the transaction's own connection, nothing is read back.
  const client = recordingClient();
  await runTransaction(async () => client, async () => CREATED, orderCreationCommit(KEY));
  assert.deepEqual(client.statements, ['BEGIN; SET LOCAL synchronous_commit = off', 'COMMIT', FLUSH_SQL]);
});

test('commit: a default transaction never waits again and never reports DurabilityNotConfirmed', async () => {
  // Payments and refunds commit this way: COMMIT itself is the wait.
  const failure = new Error('Connection terminated unexpectedly');
  const client = recordingClient({ COMMIT: failure });
  const connect = connections(client);
  await assert.rejects(runTransaction(connect, async () => 'paid', {}, noPause), (err) => err === failure);
  assert.equal(connect.asked(), 1);
  assert.ok(!client.statements.includes(FLUSH_SQL));
});

test('commit: a failed COMMIT is an error and nothing waits for the disk', async () => {
  const failure = new Error('Connection terminated unexpectedly');
  const client = recordingClient({ COMMIT: failure });
  await assert.rejects(runTransaction(async () => client, async () => 'the order', { flush: 'after-commit' }, noPause), (err) => err === failure);
  assert.deepEqual(client.statements, ['BEGIN; SET LOCAL synchronous_commit = off', 'COMMIT', 'ROLLBACK']);
});

test('commit: an error in the work rolls back, is passed on, and nothing waits for the disk', async () => {
  for (const options of [{}, { flush: 'after-commit' }]) {
    const failure = new Error('409 sold_out');
    const client = recordingClient();
    await assert.rejects(runTransaction(async () => client, async () => {
      throw failure;
    }, options, noPause), (err) => err === failure);
    assert.deepEqual(client.statements, [beginStatement(options), 'ROLLBACK']);
    assert.deepEqual(client.released, [false]);
  }
});

test('commit: a deadlock in the work is retried from the start, either way', async () => {
  for (const options of [{}, { flush: 'after-commit' }]) {
    const clients = [];
    let runs = 0;
    const result = await runTransaction(
      async () => {
        const client = recordingClient();
        clients.push(client);
        return client;
      },
      async () => {
        runs += 1;
        if (runs < 3) throw pgError(runs === 1 ? '40P01' : '40001');
        return 'done';
      },
      options,
      noPause,
    );
    assert.equal(result, 'done');
    assert.equal(runs, 3);
    assert.deepEqual(clients[0].statements, [beginStatement(options), 'ROLLBACK']);
    assert.deepEqual(clients[1].statements, [beginStatement(options), 'ROLLBACK']);
    const last = options.flush === 'after-commit' ? [beginStatement(options), 'COMMIT', FLUSH_SQL] : ['BEGIN', 'COMMIT'];
    assert.deepEqual(clients[2].statements, last);
  }
  // It gives up after maxAttempts.
  let runs = 0;
  await assert.rejects(
    runTransaction(async () => recordingClient(), async () => {
      runs += 1;
      throw pgError('40P01');
    }, { maxAttempts: 2 }, noPause),
  );
  assert.equal(runs, 2);
});

test('commit: a connection whose ROLLBACK fails is discarded', async () => {
  const client = recordingClient({ ROLLBACK: new Error('Connection terminated unexpectedly') });
  await assert.rejects(runTransaction(async () => client, async () => {
    throw new Error('boom');
  }, {}, noPause));
  assert.deepEqual(client.released, [true]);
});

function filesUnder(dir, keep) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path, keep));
    else if (keep(entry.name)) out.push(path);
  }
  return out;
}

const sources = filesUnder(join(root, 'src'), (name) => name.endsWith('.ts')).map((path) => ({
  path: relative(root, path).split('\\').join('/'),
  text: readFileSync(path, 'utf8'),
}));
const source = (path) => {
  const file = sources.find((candidate) => candidate.path === path);
  assert.ok(file, `${path} exists`);
  return file.text;
};

/** What an order creation must send through whatever `withTransaction` it is given. */
async function sendsTheWaitAfterCommit(withTransaction, client) {
  const result = await withTransaction(async (handle) => {
    await handle.query('the order');
    return 'created';
  }, orderCreationCommit(KEY));
  assert.equal(result, 'created');
  assert.deepEqual(client.statements, ['BEGIN; SET LOCAL synchronous_commit = off', 'the order', 'COMMIT', FLUSH_SQL]);
}

test('commit: the options checkout passes reach the steps through the real transaction adapter', async () => {
  // `withTransaction` is `transactionRunner` bound to the pool (src/db/tx.ts).
  // Here the same function is bound to a recording connection and given the
  // very options object checkout passes.
  assert.deepEqual(ORDER_CREATION_COMMIT, { flush: 'after-commit' });
  const client = recordingClient();
  let finished = 0;
  const withTransaction = transactionRunner(
    async () => client,
    (connection) => connection,
    async () => {
      finished += 1;
    },
  );
  await sendsTheWaitAfterCommit(withTransaction, client);
  assert.equal(finished, 1, 'the before-commit steps ran');

  // The check has teeth: an adapter that drops the options fails it.
  const dropped = recordingClient();
  const dropping = (fn) => runTransaction(async () => dropped, fn);
  await assert.rejects(sendsTheWaitAfterCommit(dropping, dropped), (err) => err.code === 'ERR_ASSERTION');
  // So does checkout calling it without its options.
  const bare = recordingClient();
  const forgetful = transactionRunner(async () => bare, (connection) => connection, async () => undefined);
  await assert.rejects(sendsTheWaitAfterCommit((fn) => forgetful(fn), bare), (err) => err.code === 'ERR_ASSERTION');

  // And the two ends are wired to these exact things.
  const tx = source('src/db/tx.ts');
  assert.match(tx, /export const withTransaction = transactionRunner\(/);
  assert.doesNotMatch(tx, /runTransaction/, 'tx.ts has no second way into the steps');
  const checkout = source('src/modules/orders/checkout.ts');
  assert.match(checkout, /import \{ orderCreationCommit \} from '\.\/commit';/);
  assert.match(checkout, /import \{ withTransaction \} from '\.\.\/\.\.\/db\/tx';/);
  assert.match(checkout, /return await withTransaction\(async \(tx\): Promise<CreateOrderResult> => \{[\s\S]*?\n {6}\}, orderCreationCommit\(scope\)\);/);
  assert.equal(orderCreationCommit(KEY).flush, ORDER_CREATION_COMMIT.flush);
  assert.equal(typeof orderCreationCommit(KEY).survived, 'function');
});

test('commit: steps registered for the end of a transaction run after the work and before COMMIT', async () => {
  const client = recordingClient();
  const withTransaction = transactionRunner(
    async () => client,
    (connection) => connection,
    async (connection) => {
      await connection.query('the last step');
    },
  );
  await withTransaction(async (handle) => {
    await handle.query('the work');
  });
  assert.deepEqual(client.statements, ['BEGIN', 'the work', 'the last step', 'COMMIT']);
});

test('commit: only order creation asks to wait for the disk after the commit', () => {
  const asking = sources.filter((file) => /after-commit/.test(file.text) && file.path !== 'src/db/transaction.ts').map((file) => file.path);
  assert.deepEqual(asking, ['src/modules/orders/commit.ts']);
  const users = sources.filter((file) => /ORDER_CREATION_COMMIT|orderCreationCommit/.test(file.text)).map((file) => file.path).sort();
  assert.deepEqual(users, ['src/modules/orders/checkout.ts', 'src/modules/orders/commit.ts']);
  const checkout = source('src/modules/orders/checkout.ts');
  assert.equal(checkout.match(/withTransaction\(/g).length, 1, 'checkout has one transaction: the order creation');
  assert.match(checkout, /\}, orderCreationCommit\(scope\)\);/);
});

test('commit: payments, cancels, expiry, refunds and the rest still wait for the disk inside COMMIT', () => {
  // None of these files names the other way to commit, a flush mode or the
  // setting, so every transaction they open uses the default.
  const mustWait = [
    'src/modules/orders/payment.ts',
    'src/modules/orders/holds.ts',
    'src/modules/orders/promoter.ts',
    'src/modules/orders/place.ts',
    'src/modules/orders/state.ts',
    'src/modules/orders/tickets.ts',
    'src/modules/orders/ledger.ts',
    'src/modules/refunds/refund.ts',
    'src/modules/refunds/event-cancel.ts',
    'src/shared/stock.ts',
  ];
  for (const path of mustWait) {
    assert.doesNotMatch(source(path), /after-commit|flush\s*:|synchronous_commit|pg_logical_emit_message/, path);
  }
  // The payment and the refund each run in a transaction opened with no options at all.
  assert.match(source('src/modules/orders/payment.ts'), /withTransaction\(async \(tx\): Promise<PaidOrder \| null> => \{/);
  for (const path of ['src/modules/orders/payment.ts', 'src/modules/refunds/refund.ts']) {
    assert.doesNotMatch(source(path), /withTransaction\([\s\S]*?\},\s*\{[^}]*flush/, path);
  }
});

test('commit: one file changes how a commit waits, and the database keeps its default', () => {
  const touching = sources
    .filter((file) => /synchronous_commit|pg_logical_emit_message|commit_delay|wal_sync_method/i.test(file.text))
    .map((file) => file.path);
  assert.deepEqual(touching, ['src/db/transaction.ts']);
  const settings = source('src/db/transaction.ts').match(/SET\s+(?:LOCAL\s+|SESSION\s+)?synchronous_commit[^'`"]*/gi) ?? [];
  assert.deepEqual(settings, ['SET LOCAL synchronous_commit = off']);
  assert.doesNotMatch(source('src/db/transaction.ts'), /set_config/i);
  // No migration and no compose setting turns the wait off for a role, the
  // database or the server: that would reach payments and tickets.
  const migrations = filesUnder(join(root, 'migrations'), () => true);
  for (const path of [...migrations, join(root, 'docker-compose.yml'), join(root, 'Dockerfile')]) {
    assert.doesNotMatch(readFileSync(path, 'utf8'), /synchronous_commit|fsync\s*=|full_page_writes/i, relative(root, path));
  }
});
