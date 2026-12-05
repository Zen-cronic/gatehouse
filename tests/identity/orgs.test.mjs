// Orgs: create, slug rules (D13), duplicate slug, list with role (D14), get.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import { assertOrg, assertList, listAll, MISSING_ID } from './_shared.mjs';

async function postOrg(token, body) {
  return api('POST', '/api/orgs', { token, body });
}

// A random slug of an exact length, from the allowed characters.
function slugOfLength(n) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i += 1) s += chars[bytes[i] % chars.length];
  return s;
}

// Short slugs can collide with data already in the database, so retry on slug_taken.
async function acceptsSlugOfLength(token, n) {
  for (let i = 0; i < 5; i += 1) {
    const res = await postOrg(token, { name: 'Bramblewood Folk Club', slug: slugOfLength(n) });
    if (res.status === 409 && res.body?.error?.code === 'slug_taken') continue;
    return res;
  }
  throw new Error(`no free slug of length ${n} after 5 tries`);
}

test('orgs: create returns 201 {org}', async () => {
  const u = await registerUser();
  const slug = uniq('cedar');
  const res = await postOrg(u.token, { name: 'Cedar Grove Music Hall', slug });
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body), ['org']);
  assertOrg(res.body.org, { name: 'Cedar Grove Music Hall', slug });
});

test('orgs: the creator becomes owner', async () => {
  const u = await registerUser();
  const org = await createOrg(u.token);
  const members = await api('GET', `/api/orgs/${org.id}/members`, { token: u.token });
  assert.equal(members.status, 200);
  assert.equal(members.body.items.length, 1);
  assert.equal(members.body.items[0].user.id, u.user.id);
  assert.equal(members.body.items[0].role, 'owner');
});

test('orgs: create without a token returns 401 unauthenticated', async () => {
  expectError(await postOrg(undefined, { name: 'Tidewater Stage', slug: uniq('tide') }), 401, 'unauthenticated');
});

test('D13: a slug of 3 and of 40 characters is accepted', async () => {
  const u = await registerUser();
  assert.equal((await acceptsSlugOfLength(u.token, 3)).status, 201);
  assert.equal((await acceptsSlugOfLength(u.token, 40)).status, 201);
});

test('D13: a slug with digits and hyphens is accepted', async () => {
  const u = await registerUser();
  const slug = `${uniq('a1')}-2b-3c`.slice(0, 40);
  const res = await postOrg(u.token, { name: 'Copperline 24 Hour Hall', slug });
  assert.equal(res.status, 201);
  assert.equal(res.body.org.slug, slug);
});

test('D13: a slug of 2 or 41 characters returns 400 validation_error', async () => {
  const u = await registerUser();
  expectError(await postOrg(u.token, { name: 'Ashdown Pavilion', slug: slugOfLength(2) }), 400, 'validation_error');
  expectError(await postOrg(u.token, { name: 'Ashdown Pavilion', slug: slugOfLength(41) }), 400, 'validation_error');
});

test('D13: an empty slug returns 400 validation_error', async () => {
  const u = await registerUser();
  expectError(await postOrg(u.token, { name: 'Ashdown Pavilion', slug: '' }), 400, 'validation_error');
});

test('D13: upper case in a slug is rejected, not folded', async () => {
  const u = await registerUser();
  const slug = uniq('upper');
  expectError(await postOrg(u.token, { name: 'Ashdown Pavilion', slug: slug.toUpperCase() }), 400, 'validation_error');
  expectError(await postOrg(u.token, { name: 'Ashdown Pavilion', slug: `A${slug}`.slice(0, 40) }), 400, 'validation_error');
});

test('D13: other characters in a slug return 400 validation_error', async () => {
  const u = await registerUser();
  for (const bad of ['has_underscore', 'has space', 'has.dot', 'slash/slug', 'emoji-\u{1F3B5}', 'café-club', 'trailing\n']) {
    expectError(await postOrg(u.token, { name: 'Ashdown Pavilion', slug: bad }), 400, 'validation_error');
  }
});

test('orgs: a duplicate slug returns 409 slug_taken', async () => {
  const a = await registerUser();
  const b = await registerUser();
  const slug = uniq('dup');
  assert.equal((await postOrg(a.token, { name: 'Marigold Theatre', slug })).status, 201);
  expectError(await postOrg(b.token, { name: 'Another Marigold', slug }), 409, 'slug_taken');
  expectError(await postOrg(a.token, { name: 'Marigold Again', slug }), 409, 'slug_taken');
});

test('orgs: two concurrent creates with one slug make exactly one org', async () => {
  const u = await registerUser();
  const slug = uniq('race');
  const results = await Promise.all(Array.from({ length: 5 }, () => postOrg(u.token, { name: 'Racing Hall', slug })));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  for (const r of results.filter((x) => x.status !== 201)) expectError(r, 409, 'slug_taken');
});

test('orgs: a missing or empty name returns 400 validation_error', async () => {
  const u = await registerUser();
  expectError(await postOrg(u.token, { slug: uniq('noname') }), 400, 'validation_error');
  expectError(await postOrg(u.token, { name: '', slug: uniq('noname') }), 400, 'validation_error');
});

test('D14: GET /api/orgs lists the caller\'s orgs, each with the caller\'s role', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const mine = await createOrg(owner.token, { name: 'Silverbirch Hall', slug: uniq('silver') });
  const theirs = await createOrg(staff.token, { name: 'Oakhaven Studio', slug: uniq('oak') });
  assert.equal((await addMember(owner.token, mine.id, staff.email, 'staff')).status, 201);

  const res = await api('GET', '/api/orgs', { token: staff.token });
  assert.equal(res.status, 200);
  assertList(res.body);
  assert.equal(res.body.items.length, 2);
  // Whether the order follows org creation or joining is not pinned here.
  const byId = Object.fromEntries(res.body.items.map((o) => [o.id, o]));
  assert.deepEqual(Object.keys(byId[theirs.id]).sort(), ['created_at', 'id', 'name', 'role', 'slug']);
  assert.equal(byId[theirs.id].role, 'owner');
  assert.equal(byId[mine.id].role, 'staff');
  assert.equal(byId[mine.id].name, 'Silverbirch Hall');
  assert.equal(byId[mine.id].slug, mine.slug);
});

test('D14: the listed role follows a role change', async () => {
  const owner = await registerUser();
  const other = await registerUser();
  const org = await createOrg(owner.token);
  await addMember(owner.token, org.id, other.email, 'staff');
  const patch = await api('PATCH', `/api/orgs/${org.id}/members/${other.user.id}`, { token: owner.token, body: { role: 'owner' } });
  assert.equal(patch.status, 200);
  const items = await listAll('/api/orgs', other.token);
  assert.equal(items.find((o) => o.id === org.id).role, 'owner');
});

test('orgs: the list does not include orgs the caller is not in', async () => {
  const a = await registerUser();
  const b = await registerUser();
  await createOrg(a.token);
  const res = await api('GET', '/api/orgs', { token: b.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items, []);
});

test('orgs: a removed member no longer sees the org in the list', async () => {
  const owner = await registerUser();
  const other = await registerUser();
  const org = await createOrg(owner.token);
  await addMember(owner.token, org.id, other.email, 'staff');
  assert.equal((await api('DELETE', `/api/orgs/${org.id}/members/${other.user.id}`, { token: owner.token })).status, 204);
  const items = await listAll('/api/orgs', other.token);
  assert.ok(!items.some((o) => o.id === org.id));
});

test('orgs: GET /api/orgs without a token returns 401 unauthenticated', async () => {
  expectError(await api('GET', '/api/orgs'), 401, 'unauthenticated');
});

test('orgs: an owner gets 200 {org}', async () => {
  const u = await registerUser();
  const org = await createOrg(u.token, { name: 'Lindenfield Arts Centre', slug: uniq('linden') });
  const res = await api('GET', `/api/orgs/${org.id}`, { token: u.token });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body), ['org']);
  assertOrg(res.body.org, { name: 'Lindenfield Arts Centre', slug: org.slug });
  assert.deepEqual(res.body.org, org);
});

test('orgs: staff get 200 {org}', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const org = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const res = await api('GET', `/api/orgs/${org.id}`, { token: staff.token });
  assert.equal(res.status, 200);
  assert.equal(res.body.org.id, org.id);
});

test('orgs: a non-member gets 404 not_found', async () => {
  const owner = await registerUser();
  const outsider = await registerUser();
  const org = await createOrg(owner.token);
  expectError(await api('GET', `/api/orgs/${org.id}`, { token: outsider.token }), 404, 'not_found');
});

test('orgs: an unknown or malformed org id returns 404 not_found', async () => {
  const u = await registerUser();
  expectError(await api('GET', `/api/orgs/${MISSING_ID}`, { token: u.token }), 404, 'not_found');
  expectError(await api('GET', '/api/orgs/12345', { token: u.token }), 404, 'not_found');
  expectError(await api('GET', '/api/orgs/not-a-uuid', { token: u.token }), 404, 'not_found');
});

test('orgs: GET an org without a token returns 401 unauthenticated', async () => {
  const u = await registerUser();
  const org = await createOrg(u.token);
  expectError(await api('GET', `/api/orgs/${org.id}`), 401, 'unauthenticated');
});
