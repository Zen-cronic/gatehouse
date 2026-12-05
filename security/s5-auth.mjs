// S5 of docs/TEST-PLAN.md: authentication.
//
//   - the login limit (D12) holds against letter case, surrounding spaces and
//     Unicode forms of the same email
//   - a victim is not locked out forever: once the window passes, the right
//     password works again
//   - a logged-out or altered token is 401
//   - the median response time of a failed login differs by under 5 ms
//     between known and unknown emails
//
//   node security/s5-auth.mjs     # BASE_URL defaults to http://localhost:8187; takes about 75 seconds
//
// Node 24, no dependencies.

import { randomBytes } from 'node:crypto';
import { api, uniq } from './setup-tenants.mjs';

let passed = 0;
let failed = 0;
const result = (ok, text) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} S5 ${text}`);
};
const login = (email, password) => api('POST', '/api/auth/login', { body: { email, password } });
const PASSWORD = 'lantern-harbour-1957';

async function register(email) {
  const res = await api('POST', '/api/auth/register', { body: { email, password: PASSWORD, name: 'Sofia Duarte' } });
  if (res.status !== 201) throw new Error(`register: ${res.status} ${res.body?.error?.code ?? ''}`);
  return res.body;
}

// 1. The limit counts every spelling of the email that logs into the same account.
// The local part has a "k", so the Kelvin sign (U+212A), which lower-cases to "k", spells it too:
// login lower-cases the email for both the lookup and the limit, so that spelling must be counted.
const local = uniq('kai');
const victim = `${local}@example.org`;
await register(victim);
const spellings = [
  victim,
  victim.toUpperCase(),
  `${local[0].toUpperCase()}${local.slice(1)}@Example.ORG`,
  victim.replace('k', '\u212a'),
  victim.toUpperCase().replace('K', '\u212a'),
];
const failures = [];
for (let i = 0; i < 11; i += 1) {
  const res = await login(spellings[i % spellings.length], 'wrong-password-123');
  failures.push(res.status);
}
// D12 (changed after round 2): the first 10 wrong attempts are 401, the 11th is already 429.
result(
  failures.slice(0, 10).every((s) => s === 401) && failures[10] === 429,
  `11 wrong passwords across ${spellings.length} spellings (case and Kelvin sign): 10 answer 401, the 11th 429 (D12) (got ${failures.join(',')})`,
);
for (const spelling of spellings) {
  const res = await login(spelling, PASSWORD);
  const label = JSON.stringify(spelling).replace(/\u212a/g, '<U+212A>');
  result(res.status === 429 && res.body?.error?.code === 'rate_limited' && Number(res.headers.get('retry-after')) >= 1,
    `the right password as ${label} answers 429 rate_limited with Retry-After while the limit is on (got ${res.status})`);
}
// Spellings that are not this account must not log in at all, so they cannot bypass the limit.
for (const [label, spelling] of [
  ['with a leading space', ` ${victim}`],
  ['with a trailing space', `${victim} `],
  ['with a full-width @', victim.replace('@', '\uff20')],
  ['NFD-decomposed (unchanged for ASCII)', victim.normalize('NFD')],
]) {
  const res = await login(spelling, PASSWORD);
  result(res.status === 401 || res.status === 429 || res.status === 400, `the right password ${label} does not log in (got ${res.status})`);
}

// 2. Not locked out forever: wait for the window to pass.
const blockedFor = Number((await login(victim, PASSWORD)).headers.get('retry-after') ?? '60');
console.log(`... waiting ${blockedFor + 1} s for the login window to pass`);
await new Promise((r) => setTimeout(r, (blockedFor + 1) * 1000));
const after = await login(victim, PASSWORD);
result(after.status === 200 && typeof after.body?.token === 'string', `after the window the right password logs in again (got ${after.status})`);

// 2b. D12: after exactly 10 failures the right password still logs in.
{
  const tenth = `${uniq('ten')}@example.org`;
  await register(tenth);
  const wrong = [];
  for (let i = 0; i < 10; i += 1) wrong.push((await login(tenth, 'wrong-password-123')).status);
  const right = await login(tenth, PASSWORD);
  result(wrong.every((x) => x === 401) && right.status === 200, `10 wrong passwords (all 401), then the right one logs in (D12) (got ${right.status})`);
}

// 3. Tokens: logged out and altered.
const token = after.body.token;
const flip = (t, i) => t.slice(0, i) + (t[i] === 'A' ? 'B' : 'A') + t.slice(i + 1);
for (const [label, value] of [
  ['the last character changed', flip(token, token.length - 1)],
  ['the first character changed', flip(token, 0)],
  ['one character cut off', token.slice(0, -1)],
  ['one character added', `${token}A`],
  ['in lower case', token.toLowerCase() === token ? token.toUpperCase() : token.toLowerCase()],
  ['as a JWT with alg none', 'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.'],
]) {
  const res = await api('GET', '/api/me', { token: value });
  result(res.status === 401, `a token with ${label} is 401 (got ${res.status})`);
}
for (const [label, header] of [
  ['the scheme "Basic"', `Basic ${token}`],
  ['two spaces after Bearer', `Bearer  ${token}`],
  ['the token twice', `Bearer ${token}, Bearer ${token}`],
]) {
  const res = await api('GET', '/api/me', { headers: { authorization: header } });
  result(res.status === 401, `an Authorization header with ${label} is 401 (got ${res.status})`);
}
const out = await api('POST', '/api/auth/logout', { token });
const reuse = await api('GET', '/api/me', { token });
result(out.status === 204 && reuse.status === 401, `after logout the token is 401 (logout ${out.status}, reuse ${reuse.status})`);

// 4. Timing: failed logins for known and unknown emails. One attempt per email,
// so the limit never comes on; the two kinds are interleaved.
const N = 40;
const known = [];
for (let i = 0; i < N; i += 1) known.push((await register(`${uniq('known')}@example.org`)).user.email);
const unknown = Array.from({ length: N }, () => `${uniq('nobody')}@example.org`);
const time = async (email) => {
  const t0 = process.hrtime.bigint();
  const res = await login(email, `wrong-${randomBytes(6).toString('hex')}`);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (res.status !== 401) throw new Error(`timing login answered ${res.status}`);
  return ms;
};
await time(`${uniq('warmup')}@example.org`);
const tk = [];
const tu = [];
for (let i = 0; i < N; i += 1) {
  tk.push(await time(known[i]));
  tu.push(await time(unknown[i]));
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2;
};
const diff = Math.abs(median(tk) - median(tu));
result(diff < 5, `median failed-login time: known ${median(tk).toFixed(1)} ms, unknown ${median(tu).toFixed(1)} ms, difference ${diff.toFixed(1)} ms (limit 5)`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
