// Regression: an org with very many owners can still change its members.
// A member change takes a place in line for every owner's membership row
// (T22). The statement that did so had one result column per owner, and
// PostgreSQL allows 1,664 columns: past that many owners every add, role
// change and removal answered 500, the removal that would have lowered the
// count included. The statement now has one row per member instead.
//
// The 1,700 owners are written straight into the database of the stack
// under test, because registering them through the API would take minutes.
// That goes through `docker compose exec db psql`, so the test runs only
// when Docker is reachable and this checkout's compose project is the stack
// that BASE_URL points at; otherwise it is skipped with the reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { api, BASE_URL, brief } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OWNERS = 1700;

function compose(...args) {
  return execFileSync('docker', ['compose', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 }).trim();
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
    // The URL itself is not printed: it can carry credentials.
    return "BASE_URL does not point at this checkout's compose stack";
  }
  return null;
}

/** One statement as the database owner; returns what it printed. */
function sql(statement) {
  return compose('exec', '-T', 'db', 'psql', '-U', 'gatehouse', '-d', 'gatehouse', '-qtA', '-v', 'ON_ERROR_STOP=1', '-c', statement);
}

const reason = whyNot();

test('an org with 1,700 owners: adding a member, demoting an owner and removing an owner answer as the rules say, never 500', { skip: reason ?? false, timeout: 90_000 }, async () => {
  const founder = await registerUser();
  const org = await createOrg(founder.token);
  // Both ids go into SQL run as the database owner, so each must be a UUID and nothing else.
  assert.match(org.id, UUID, 'the org id from the API is a UUID');
  assert.match(founder.user.id, UUID, 'the user id from the API is a UUID');

  // 1,700 more owners. They never log in, so the password hash is a placeholder.
  sql(`WITH people AS (
         INSERT INTO users (email, name, password_hash)
         SELECT 'owner-' || n || '-${org.id}@example.org', 'Owner ' || n, 'never-logs-in'
           FROM generate_series(1, ${OWNERS}) AS n
         RETURNING id
       )
       INSERT INTO memberships (org_id, user_id, role)
       SELECT '${org.id}', id, 'owner' FROM people`);
  const count = (role) => Number(sql(`SELECT count(*) FROM memberships WHERE org_id = '${org.id}' AND role = '${role}'`));
  assert.equal(count('owner'), OWNERS + 1);
  const [demoted, removed] = sql(
    `SELECT user_id FROM memberships WHERE org_id = '${org.id}' AND user_id <> '${founder.user.id}' ORDER BY user_id LIMIT 2`,
  ).split('\n');
  assert.match(demoted, UUID);
  assert.match(removed, UUID);

  const guest = await registerUser();
  const added = await addMember(founder.token, org.id, guest.email, 'staff');
  assert.equal(added.status, 201, `adding a member: ${brief(added)}`);

  const demotion = await api('PATCH', `/api/orgs/${org.id}/members/${demoted}`, { token: founder.token, body: { role: 'staff' } });
  assert.equal(demotion.status, 200, `demoting an owner: ${brief(demotion)}`);
  assert.equal(demotion.body.role, 'staff');

  const removal = await api('DELETE', `/api/orgs/${org.id}/members/${removed}`, { token: founder.token });
  assert.equal(removal.status, 204, `removing an owner: ${brief(removal)}`);

  // A team write that names two of them still works too.
  const team = await api('POST', `/api/orgs/${org.id}/teams`, { token: founder.token, body: { name: 'Board' } });
  assert.equal(team.status, 201, brief(team));
  const joined = await api('POST', `/api/orgs/${org.id}/teams/${team.body.team.id}/members`, {
    token: founder.token,
    body: { user_id: demoted, role: 'member' },
  });
  assert.equal(joined.status, 201, `adding the demoted owner to a team: ${brief(joined)}`);

  assert.equal(count('owner'), OWNERS - 1, 'one owner was demoted and one removed');
  assert.equal(count('staff'), 2, 'the new member and the demoted owner');
});
