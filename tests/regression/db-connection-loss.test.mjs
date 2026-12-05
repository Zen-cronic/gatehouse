// Regression: losing a database connection that a request is using must not
// end the API process. One login is made to wait inside its transaction (on
// a lock this test holds), the database backend serving it is terminated,
// and the API must answer that request with a 500, answer the next requests
// normally, and still be the same process.
//
// This needs to reach the database of the stack under test, which the API
// does not expose. It goes through `docker compose exec db psql`, so it runs
// only when Docker is reachable and this checkout's compose project is the
// stack that BASE_URL points at; otherwise it is skipped with the reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL, uniq } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

function compose(...args) {
  return execFileSync('docker', ['compose', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 }).trim();
}

// Why the test cannot run here, or null when it can.
function whyNot() {
  let published;
  try {
    published = compose('port', 'api', '8080');
  } catch {
    return 'Docker is not reachable, or this checkout has no running compose stack';
  }
  const port = published.split(':').pop();
  const target = new URL(BASE_URL);
  const wanted = target.port || (target.protocol === 'https:' ? '443' : '80');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || port !== wanted) {
    return `BASE_URL (${BASE_URL}) is not this checkout's compose stack (port ${port})`;
  }
  return null;
}

function apiProcess() {
  const id = compose('ps', '-q', 'api');
  const out = execFileSync('docker', ['inspect', '-f', '{{.RestartCount}} {{.State.StartedAt}} {{.State.Pid}}', id], { encoding: 'utf8' });
  return out.trim();
}

// A psql session as the database owner. `ask` sends one statement and waits for the line it prints.
function openPsql() {
  const child = spawn('docker', ['compose', 'exec', '-T', 'db', 'psql', '-U', 'gatehouse', '-d', 'gatehouse', '-qtA', '-v', 'ON_ERROR_STOP=1'], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
  });
  return {
    async ask(sql, prefix) {
      buffer = '';
      child.stdin.write(`${sql}\n`);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const line = buffer.split('\n').find((candidate) => candidate.startsWith(prefix));
        if (line !== undefined) return line.slice(prefix.length);
        if (Date.now() > deadline) throw new Error(`psql did not answer "${prefix}" in time`);
        await sleep(50);
      }
    },
    close() {
      child.stdin.end('\\q\n');
    },
  };
}

const reason = whyNot();

test('a database connection lost under a request does not end the API process', { skip: reason ?? false }, async () => {
  const before = apiProcess();
  const email = `${uniq('lostconn')}@example.org`;
  const psql = openPsql();
  try {
    // The key the API locks while it records a failed login for this email.
    assert.equal(await psql.ask(`SELECT 'locked:' || 1 FROM (SELECT pg_advisory_lock(hashtextextended('login:${email}', 0))) held;`, 'locked:'), '1');

    // This login fails, and then waits inside its transaction for that lock.
    const waiting = api('POST', '/api/auth/login', { body: { email, password: 'not the password' } }).catch((err) => err);
    let blocked = '0';
    for (let i = 0; i < 100 && blocked !== '1'; i += 1) {
      await sleep(100);
      blocked = await psql.ask("SELECT 'blocked:' || count(*) FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid));", 'blocked:');
    }
    assert.equal(blocked, '1', 'the login is not waiting on the lock');

    // Terminate the backend that serves that request, and only that one.
    const killed = await psql.ask(
      "SELECT 'killed:' || count(*) FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))) done;",
      'killed:',
    );
    assert.equal(killed, '1');

    const failed = await waiting;
    assert.ok(!(failed instanceof Error), `the request got no answer: ${failed?.cause?.code ?? failed?.message}`);
    assert.equal(failed.status, 500);
    assert.equal(failed.body?.error?.code, 'internal_error');

    // The very next requests work, including ones that need the database.
    assert.equal((await api('GET', '/api/health')).status, 200);
    const user = await registerUser();
    const login = await api('POST', '/api/auth/login', { body: { email: user.email, password: user.password } });
    assert.equal(login.status, 200);
    // The same login as before now gets its ordinary answer.
    await psql.ask("SELECT 'unlocked:' || 1 FROM (SELECT pg_advisory_unlock_all()) freed;", 'unlocked:');
    assert.equal((await api('POST', '/api/auth/login', { body: { email, password: 'not the password' } })).status, 401);

    await sleep(500);
    assert.equal(apiProcess(), before, 'the API process restarted');
  } finally {
    psql.close();
  }
});
