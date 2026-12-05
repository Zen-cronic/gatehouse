// Regression: one account per email whatever the letter case (D4), and an
// email that registration returns is one that login accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

const password = 'a-long-enough-passphrase';
const register = (email) => api('POST', '/api/auth/register', { body: { email, password, name: 'Marguerite Oyelaran' } });
const login = (email) => api('POST', '/api/auth/login', { body: { email, password } });

test('D4: letters whose case forms do not pair up one to one cannot make two accounts', async () => {
  const tag = uniq('sigma');
  // Final sigma, sigma and capital sigma are three spellings of one letter.
  const spellings = [`ς${tag}@example.org`, `σ${tag}@example.org`, `Σ${tag}@EXAMPLE.ORG`];
  const results = [];
  for (const email of spellings) results.push(await register(email));
  const created = results.filter((res) => res.status === 201);
  assert.ok(created.length <= 1, `${created.length} accounts were created for one address`);
  // Whatever was accepted must log in under every spelling.
  for (const res of created) {
    for (const email of spellings) assert.equal((await login(email)).status, 200, 'a spelling of a registered address cannot log in');
  }
});

test('D4: an address with a letter outside ASCII is not a valid email', async () => {
  const tag = uniq('latin');
  expectError(await register(`josé${tag}@example.org`), 400, 'validation_error');
  expectError(await register(`${tag}@exämple.org`), 400, 'validation_error');
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  expectError(await addMember(owner.token, org.id, `ς${tag}@example.org`, 'staff'), 400, 'validation_error');
});

test('D4: an ASCII address is one account in every letter case', async () => {
  const tag = uniq('case');
  const first = await register(`Quentin.${tag}@Example.ORG`);
  assert.equal(first.status, 201);
  assert.equal(first.body.user.email, `quentin.${tag}@example.org`);
  expectError(await register(`QUENTIN.${tag}@example.org`), 409, 'email_taken');
  assert.equal((await login(`qUENTIN.${tag}@EXAMPLE.org`)).status, 200);
});

test('D11: a 254-character address that grows when lower-cased is refused, not stored longer', async () => {
  const tag = uniq('long');
  const domain = '@example.org';
  // A capital dotted I becomes two characters in lower case.
  const local = `İ${tag}`.padEnd(254 - domain.length, 'a');
  const res = await register(local + domain);
  if (res.status === 201) {
    assert.ok([...res.body.user.email].length <= 254, 'the returned email is longer than the limit');
    assert.equal((await login(res.body.user.email)).status, 200, 'the returned email cannot log in');
  } else {
    expectError(res, 400, 'validation_error');
  }
});

test('D11: every email registration returns is accepted by login, at the length limit too', async () => {
  const tag = uniq('max');
  const domain = '@Example.org';
  const email = `${tag}`.toUpperCase().padEnd(254 - domain.length, 'B') + domain;
  assert.equal(email.length, 254);
  const res = await register(email);
  assert.equal(res.status, 201);
  assert.equal(res.body.user.email, email.toLowerCase());
  assert.equal((await login(res.body.user.email)).status, 200);
  assert.equal((await login(email)).status, 200);
});
