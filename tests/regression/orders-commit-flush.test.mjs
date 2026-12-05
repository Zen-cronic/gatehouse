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
import { beginStatement, FLUSH_SQL, RELAX_COMMIT_SQL, runTransaction } from '../../src/db/transaction.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * A connection that records every statement. `on` maps a statement to what
 * it should do instead of succeeding: throw an error, or wait for a promise.
 */
function recordingClient(on = {}) {
  const client = {
    statements: [],
    released: [],
    async query(text) {
      client.statements.push(text);
      const behaviour = on[text];
      if (behaviour instanceof Error) throw behaviour;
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

test('commit: a failed wait for the disk is an error, the work is not run again, and the connection is discarded', async () => {
  // 40P01 is a code the helper retries when it comes from the work itself.
  for (const failure of [new Error('Connection terminated unexpectedly'), pgError('57P01'), pgError('57014'), pgError('40P01')]) {
    const client = recordingClient({ [FLUSH_SQL]: failure });
    let connects = 0;
    let runs = 0;
    await assert.rejects(
      runTransaction(
        async () => {
          connects += 1;
          return client;
        },
        async () => {
          runs += 1;
          return 'the order';
        },
        { flush: 'after-commit' },
        noPause,
      ),
      (err) => err === failure,
    );
    assert.equal(runs, 1, 'the work ran once');
    assert.equal(connects, 1, 'no second attempt');
    assert.deepEqual(client.statements, ['BEGIN; SET LOCAL synchronous_commit = off', 'COMMIT', FLUSH_SQL], 'no ROLLBACK after a COMMIT that succeeded');
    assert.deepEqual(client.released, [true], 'the connection is not reused');
  }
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

test('commit: only order creation asks to wait for the disk after the commit', () => {
  const asking = sources.filter((file) => /after-commit/.test(file.text) && file.path !== 'src/db/transaction.ts').map((file) => file.path);
  assert.deepEqual(asking, ['src/modules/orders/checkout.ts']);
  const checkout = source('src/modules/orders/checkout.ts');
  assert.equal(checkout.match(/flush: 'after-commit'/g).length, 1);
  assert.equal(checkout.match(/withTransaction\(/g).length, 1, 'checkout has one transaction: the order creation');
  assert.match(checkout, /\}, ORDER_CREATION_COMMIT\);/);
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
