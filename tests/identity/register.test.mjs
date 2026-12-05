// POST /api/auth/register: fields, limits (D11), duplicate email in any case (D4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { assertUser, newPassword } from './_shared.mjs';

function email(prefix = 'reg') {
  return `${uniq(prefix)}@example.org`;
}

async function register(body) {
  return api('POST', '/api/auth/register', { body });
}

test('register: returns 201 {user, token}', async () => {
  const e = email();
  const res = await register({ email: e, password: newPassword(), name: 'Rosalind Achebe' });
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body).sort(), ['token', 'user']);
  assertUser(res.body.user, { email: e, name: 'Rosalind Achebe' });
  assert.equal(typeof res.body.token, 'string');
  assert.ok(res.body.token.length > 0);
});

test('register: the token works on /api/me', async () => {
  const e = email();
  const res = await register({ email: e, password: newPassword(), name: 'Bartholomew Nakamura' });
  const me = await api('GET', '/api/me', { token: res.body.token });
  assert.equal(me.status, 200);
  assert.deepEqual(me.body.user, res.body.user);
});

test('D4: the email is stored and returned lower-cased', async () => {
  const base = uniq('mixed');
  const res = await register({ email: `${base.toUpperCase()}@Example.ORG`, password: newPassword(), name: 'Celestine Moreau' });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.email, `${base}@example.org`);
});

test('D4: a duplicate email returns 409 email_taken', async () => {
  const e = email();
  assert.equal((await register({ email: e, password: newPassword(), name: 'Dorian Osei' })).status, 201);
  const res = await register({ email: e, password: newPassword(), name: 'Dorian Osei' });
  expectError(res, 409, 'email_taken');
});

test('D4: a duplicate email in another letter case returns 409 email_taken', async () => {
  const e = email('case');
  assert.equal((await register({ email: e, password: newPassword(), name: 'Evangeline Kask' })).status, 201);
  for (const variant of [e.toUpperCase(), e[0].toUpperCase() + e.slice(1), e.replace('@example.org', '@EXAMPLE.org')]) {
    const res = await register({ email: variant, password: newPassword(), name: 'Evangeline Kask' });
    expectError(res, 409, 'email_taken');
  }
});

test('D4: an email registered in upper case blocks the lower-case form', async () => {
  const e = email('upper');
  assert.equal((await register({ email: e.toUpperCase(), password: newPassword(), name: 'Florian Adeyemi' })).status, 201);
  expectError(await register({ email: e, password: newPassword(), name: 'Florian Adeyemi' }), 409, 'email_taken');
});

test('D4: an email with surrounding spaces returns 400 validation_error', async () => {
  for (const e of [` ${email()}`, `${email()} `]) {
    expectError(await register({ email: e, password: newPassword(), name: 'Gwendolyn Iyer' }), 400, 'validation_error');
  }
});

test('D11: password of 9 characters returns 400 validation_error', async () => {
  expectError(await register({ email: email(), password: newPassword(9), name: 'Horatio Lindgren' }), 400, 'validation_error');
});

test('D11: password of 10 characters is accepted', async () => {
  const res = await register({ email: email(), password: newPassword(10), name: 'Isadora Mbeki' });
  assert.equal(res.status, 201);
});

test('D11: password of 1,024 characters is accepted', async () => {
  const res = await register({ email: email(), password: newPassword(1024), name: 'Jasper Quintero' });
  assert.equal(res.status, 201);
});

test('D11: password of 1,025 characters returns 400 validation_error', async () => {
  expectError(await register({ email: email(), password: newPassword(1025), name: 'Katarina Oyelaran' }), 400, 'validation_error');
});

test('D11: password length counts Unicode code points (10 emoji are accepted)', async () => {
  const res = await register({ email: email(), password: '\u{1F511}'.repeat(10), name: 'Leopold Sandoval' });
  assert.equal(res.status, 201);
});

test('D11: password length counts Unicode code points (9 emoji are rejected)', async () => {
  const res = await register({ email: email(), password: '\u{1F511}'.repeat(9), name: 'Leopold Sandoval' });
  expectError(res, 400, 'validation_error');
});

test('D11: name of 1 and 200 characters is accepted', async () => {
  assert.equal((await register({ email: email(), password: newPassword(), name: 'Q' })).status, 201);
  assert.equal((await register({ email: email(), password: newPassword(), name: 'n'.repeat(200) })).status, 201);
});

test('D11: an empty name or one over 200 characters returns 400 validation_error', async () => {
  expectError(await register({ email: email(), password: newPassword(), name: '' }), 400, 'validation_error');
  expectError(await register({ email: email(), password: newPassword(), name: 'n'.repeat(201) }), 400, 'validation_error');
});

test('D11: an email over 254 characters returns 400 validation_error', async () => {
  const local = 'a'.repeat(64);
  const domain = `${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.example.org`;
  const long = `${local}@${domain}`;
  assert.ok(long.length > 254);
  expectError(await register({ email: long, password: newPassword(), name: 'Mirela Draganova' }), 400, 'validation_error');
});

test('D11: a value that does not look like an email returns 400 validation_error', async () => {
  for (const e of ['plainaddress', 'no-at-sign.example.org', '@example.org', 'someone@', '']) {
    expectError(await register({ email: e, password: newPassword(), name: 'Nikolai Abernathy' }), 400, 'validation_error');
  }
});

test('register: each missing field returns 400 validation_error', async () => {
  const full = { email: email(), password: newPassword(), name: 'Ottoline Varga' };
  for (const key of Object.keys(full)) {
    const body = { ...full };
    delete body[key];
    expectError(await register(body), 400, 'validation_error');
  }
});

test('register: a failed register does not take the email', async () => {
  const e = email();
  expectError(await register({ email: e, password: newPassword(5), name: 'Perpetua Holm' }), 400, 'validation_error');
  assert.equal((await register({ email: e, password: newPassword(), name: 'Perpetua Holm' })).status, 201);
});

test('register: the new user can log in with the same password', async () => {
  const e = email();
  const pw = newPassword();
  assert.equal((await register({ email: e, password: pw, name: 'Quentin Abara' })).status, 201);
  const res = await api('POST', '/api/auth/login', { body: { email: e, password: pw } });
  assert.equal(res.status, 200);
});

test('register: two concurrent registrations of one email create exactly one user', async () => {
  const e = email('race');
  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) => register({ email: i % 2 ? e.toUpperCase() : e, password: newPassword(), name: 'Rhiannon Takahashi' })),
  );
  const created = results.filter((r) => r.status === 201);
  assert.equal(created.length, 1, `statuses: ${results.map((r) => r.status).join(',')}`);
  for (const r of results.filter((x) => x.status !== 201)) expectError(r, 409, 'email_taken');
});
