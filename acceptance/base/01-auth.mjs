// Base spec: runtime contract, malformed input, register, login, logout, tokens and org members.
// Checks each sentence of those sections against the running API.
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, uniq, isZ } from './lib.mjs';

sec('Runtime contract');
{
  const r = await req('GET', '/health');
  check('health 200 {"status":"ok"}', r.status === 200 && r.text.replace(/\s/g, '') === '{"status":"ok"}', r.text);
  check('health content-type json', (r.headers.get('content-type') || '').includes('application/json'));
  const nf = await req('GET', '/nope-nope');
  expectErr('unknown route 404 error body', nf, 404, 'not_found');
  const bad = await req('POST', '/auth/register', { raw: '{"email":', headers: { 'Content-Type': 'application/json' } });
  expectErr('bad JSON is 400 validation_error', bad, 400, 'validation_error');
  const arr = await req('POST', '/auth/register', { body: [1, 2] });
  expectErr('array body 400', arr, 400, 'validation_error');
  const nul = await req('POST', '/auth/register', { raw: 'null', headers: { 'Content-Type': 'application/json' } });
  expectErr('null body 400', nul, 400, 'validation_error');
  const wrongType = await req('POST', '/auth/register', { body: { email: 5, password: {}, name: [] } });
  expectErr('wrong types 400', wrongType, 400, 'validation_error');
  const huge = await req('POST', '/auth/register', { body: { email: `${uniq('h')}@example.com`, password: 'correct-horse-battery', name: 'x'.repeat(200000) } });
  check('huge string is 4xx', huge.status >= 400 && huge.status < 500 && huge.json?.error?.code, { s: huge.status, b: huge.text.slice(0, 200) });
  note('huge name status', `${huge.status} ${huge.json?.error?.code}`);
  const noAuth = await req('GET', '/me');
  expectErr('no token 401', noAuth, 401, 'unauthenticated');
  const badTok = await req('GET', '/me', { token: 'garbage.token.value' });
  expectErr('bad token 401', badTok, 401, 'unauthenticated');
  const basic = await req('GET', '/me', { headers: { Authorization: 'Basic abc' } });
  expectErr('non-bearer scheme 401', basic, 401, 'unauthenticated');
}

sec('Auth');
const email = `${uniq('A')}@Example.Com`;
{
  const r = await req('POST', '/auth/register', { body: { email, password: 'correct-horse-battery', name: 'Alice Tester' } });
  check('register 201', r.status === 201, r.text);
  const u = r.json?.user || {};
  check('register returns {user, token}', u.id && typeof r.json?.token === 'string' && r.json.token.length > 10, r.text);
  check('user has id,email,name', typeof u.id === 'string' && typeof u.email === 'string' && u.name === 'Alice Tester', u);
  check('user has no password/hash/token', !/pass|hash|token/i.test(Object.keys(u).join(',')), Object.keys(u));
  note('user keys', Object.keys(u).join(','));
  note('email as returned', u.email);
  note('top-level keys', Object.keys(r.json).join(','));
  for (const k of Object.keys(u)) if (/_at$/.test(k)) check(`user.${k} is Z timestamp`, isZ(u[k]), u[k]);

  const dup = await req('POST', '/auth/register', { body: { email: email.toLowerCase(), password: 'correct-horse-battery', name: 'B' } });
  expectErr('duplicate email (case-insens) 409 email_taken', dup, 409, 'email_taken');
  const dup2 = await req('POST', '/auth/register', { body: { email: email.toUpperCase(), password: 'correct-horse-battery', name: 'B' } });
  expectErr('duplicate email upper 409 email_taken', dup2, 409, 'email_taken');

  const short = await req('POST', '/auth/register', { body: { email: `${uniq('s')}@example.com`, password: '123456789', name: 'S' } });
  expectErr('password 9 chars 400', short, 400, 'validation_error');
  const ten = await req('POST', '/auth/register', { body: { email: `${uniq('s')}@example.com`, password: '1234567890', name: 'S' } });
  check('password 10 chars 201', ten.status === 201, ten.text);
  const max = await req('POST', '/auth/register', { body: { email: `${uniq('s')}@example.com`, password: 'a'.repeat(1024), name: 'S' } });
  check('password 1024 chars 201', max.status === 201, max.text.slice(0, 200));
  const maxLogin = await req('POST', '/auth/login', { body: { email: max.json?.user?.email, password: 'a'.repeat(1024) } });
  check('login with 1024-char password 200', maxLogin.status === 200, maxLogin.text.slice(0, 200));
  const maxWrong = await req('POST', '/auth/login', { body: { email: max.json?.user?.email, password: 'a'.repeat(1023) + 'b' } });
  expectErr('1024-char pw differing in last char rejected (no truncation)', maxWrong, 401, 'unauthenticated');
  const over = await req('POST', '/auth/register', { body: { email: `${uniq('s')}@example.com`, password: 'a'.repeat(1025), name: 'S' } });
  expectErr('password 1025 chars 400', over, 400, 'validation_error');
  const noName = await req('POST', '/auth/register', { body: { email: `${uniq('s')}@example.com`, password: 'correct-horse-battery' } });
  expectErr('missing name 400', noName, 400, 'validation_error');
  const emptyName = await req('POST', '/auth/register', { body: { email: `${uniq('s')}@example.com`, password: 'correct-horse-battery', name: '' } });
  note('empty name', `${emptyName.status} ${emptyName.json?.error?.code || ''}`);
  const badEmail = await req('POST', '/auth/register', { body: { email: 'not-an-email', password: 'correct-horse-battery', name: 'S' } });
  expectErr('invalid email 400', badEmail, 400, 'validation_error');
  const noEmail = await req('POST', '/auth/register', { body: { password: 'correct-horse-battery', name: 'S' } });
  expectErr('missing email 400', noEmail, 400, 'validation_error');
  const extra = await req('POST', '/auth/register', { body: { email: `${uniq('s')}@example.com`, password: 'correct-horse-battery', name: 'S', role: 'admin', zzz: 1 } });
  note('unexpected fields on register', `${extra.status} ${extra.json?.error?.code || ''}`);
  check('unexpected fields not 5xx', extra.status < 500);

  const l = await req('POST', '/auth/login', { body: { email: email.toUpperCase(), password: 'correct-horse-battery' } });
  check('login 200 case-insensitive email', l.status === 200 && l.json?.token && l.json?.user?.id === u.id, l.text);
  check('login user no secrets', !/pass|hash|token/i.test(Object.keys(l.json?.user || {}).join(',')));
  const w1 = await req('POST', '/auth/login', { body: { email, password: 'wrong-password-1' } });
  const w2 = await req('POST', '/auth/login', { body: { email: `${uniq('none')}@example.com`, password: 'wrong-password-1' } });
  expectErr('login wrong password 401', w1, 401, 'unauthenticated');
  expectErr('login unknown email 401', w2, 401, 'unauthenticated');
  check('login failures have same message', w1.json?.error?.message === w2.json?.error?.message, [w1.json?.error?.message, w2.json?.error?.message]);
  const lm = await req('POST', '/auth/login', { body: { email } });
  note('login missing password', `${lm.status} ${lm.json?.error?.code}`);
  check('login missing password is 400 or 401', [400, 401].includes(lm.status));

  const me = await req('GET', '/me', { token: l.json.token });
  check('GET /me 200 {user}', me.status === 200 && me.json?.user?.id === u.id && !me.json.token, me.text);
  // both tokens valid simultaneously
  const me0 = await req('GET', '/me', { token: r.json.token });
  check('register token still valid after a later login', me0.status === 200);
  const lo = await req('POST', '/auth/logout', { token: l.json.token });
  check('logout 204 empty body', lo.status === 204 && lo.text === '', { s: lo.status, t: lo.text });
  const me2 = await req('GET', '/me', { token: l.json.token });
  expectErr('token rejected after logout', me2, 401, 'unauthenticated');
  const me3 = await req('GET', '/me', { token: r.json.token });
  check('other token of same user still valid after logout', me3.status === 200, me3.status);
  note('other token after logout', me3.status);
  const lo2 = await req('POST', '/auth/logout');
  expectErr('logout without token 401', lo2, 401, 'unauthenticated');
  const lo3 = await req('POST', '/auth/logout', { token: l.json.token });
  expectErr('logout with logged-out token 401', lo3, 401, 'unauthenticated');
}

sec('Auth rate limit');
{
  const u = await mkUser();
  const codes = [];
  for (let i = 0; i < 12; i++) {
    const r = await req('POST', '/auth/login', { body: { email: u.email, password: 'wrong-password-x' } });
    codes.push(r.status);
  }
  note('failed login statuses 1..12', codes.join(','));
  check('first 10 failed logins are 401', codes.slice(0, 10).every((c) => c === 401), codes);
  check('11th failed login is 429 (more than 10)', codes[10] === 429 || codes[11] === 429, codes);
  note('which attempt first got 429', codes.indexOf(429) + 1);
  const right = await req('POST', '/auth/login', { body: { email: u.email, password: u.password } });
  expectErr('right password also 429 while limited', right, 429, 'rate_limited');
  const upper = await req('POST', '/auth/login', { body: { email: u.email.toUpperCase(), password: u.password } });
  expectErr('rate limit is case-insensitive on email', upper, 429, 'rate_limited');
  const other = await mkUser();
  const o = await req('POST', '/auth/login', { body: { email: other.email, password: other.password } });
  check('other email not limited', o.status === 200, o.status);
  const stillOk = await req('GET', '/me', { token: u.token });
  check('existing token works while login limited', stillOk.status === 200);
  // unknown email also limited?
  const ghost = `${uniq('ghost')}@example.com`;
  const gc = [];
  for (let i = 0; i < 12; i++) gc.push((await req('POST', '/auth/login', { body: { email: ghost, password: 'wrong-password-x' } })).status);
  note('unknown-email failed login statuses', gc.join(','));
}

sec('Orgs');
const a = await mkUser('Owner A');
const b = await mkUser('Staff B');
const c = await mkUser('Outsider C');
{
  const slug = uniq('s').toLowerCase();
  const r = await req('POST', '/orgs', { token: a.token, body: { name: 'Acme', slug } });
  check('create org 201 {org}', r.status === 201 && r.json?.org?.id && r.json.org.slug === slug && r.json.org.name === 'Acme', r.text);
  note('org keys', Object.keys(r.json?.org || {}).join(','));
  const orgId = r.json.org.id;
  const dup = await req('POST', '/orgs', { token: b.token, body: { name: 'Other', slug } });
  expectErr('duplicate slug 409 slug_taken', dup, 409, 'slug_taken');
  for (const [s, label] of [['ab', '2 chars'], ['a'.repeat(41), '41 chars'], ['Abc-Def', 'uppercase'], ['abc_def', 'underscore'], ['abc def', 'space'], ['', 'empty'], [123, 'number']]) {
    const x = await req('POST', '/orgs', { token: a.token, body: { name: 'N', slug: s } });
    expectErr(`slug invalid: ${label} 400`, x, 400, 'validation_error');
  }
  const ok3 = await req('POST', '/orgs', { token: a.token, body: { name: 'N', slug: uniq('').slice(-3).toLowerCase().padEnd(3, 'x') } });
  note('3-char slug', `${ok3.status} ${ok3.text.slice(0, 80)}`);
  const s40 = (uniq('z').toLowerCase() + '-'.repeat(40)).slice(0, 39) + 'a';
  const ok40 = await req('POST', '/orgs', { token: a.token, body: { name: 'N', slug: s40 } });
  check('40-char slug with hyphens 201', ok40.status === 201, ok40.text.slice(0, 200));
  const noName = await req('POST', '/orgs', { token: a.token, body: { slug: uniq('s').toLowerCase() } });
  expectErr('org missing name 400', noName, 400, 'validation_error');
  const un = await req('POST', '/orgs', { body: { name: 'N', slug: uniq('s').toLowerCase() } });
  expectErr('create org no auth 401', un, 401, 'unauthenticated');

  const list = await req('GET', '/orgs', { token: a.token });
  check('GET /orgs paginated shape', list.status === 200 && Array.isArray(list.json?.items) && 'next_cursor' in list.json, list.text.slice(0, 200));
  const mine = list.json.items.find((o) => (o.id || o.org?.id) === orgId);
  check('org list item has caller role owner', mine && mine.role === 'owner', list.json.items[0]);
  note('org list item keys', Object.keys(list.json.items[0] || {}).join(','));
  check('org list oldest first', list.json.items[0] && (list.json.items[0].id || list.json.items[0].org?.id) === orgId, list.json.items.map((o) => o.slug));
  const listC = await req('GET', '/orgs', { token: c.token });
  check('non-member org list empty', listC.status === 200 && listC.json.items.length === 0 && listC.json.next_cursor === null, listC.text);

  const g = await req('GET', `/orgs/${orgId}`, { token: a.token });
  check('GET org 200 {org}', g.status === 200 && g.json?.org?.id === orgId, g.text);
  const gc = await req('GET', `/orgs/${orgId}`, { token: c.token });
  expectErr('GET org as non-member 404', gc, 404, 'not_found');
  const gu = await req('GET', `/orgs/${orgId}`);
  expectErr('GET org no auth 401', gu, 401, 'unauthenticated');
  const gx = await req('GET', `/orgs/does-not-exist`, { token: a.token });
  expectErr('GET unknown org 404', gx, 404, 'not_found');

  sec('Members');
  const m0 = await req('GET', `/orgs/${orgId}/members`, { token: a.token });
  check('members list shape {user, role}', m0.status === 200 && m0.json.items.length === 1 && m0.json.items[0].user?.id === a.id && m0.json.items[0].role === 'owner', m0.text);
  check('member user no secrets', !/pass|hash|token/i.test(JSON.stringify(m0.json.items)), m0.text);
  const add = await req('POST', `/orgs/${orgId}/members`, { token: a.token, body: { email: b.email.toUpperCase(), role: 'staff' } });
  check('add member 201 {user, role}', add.status === 201 && add.json?.user?.id === b.id && add.json.role === 'staff', add.text);
  const again = await req('POST', `/orgs/${orgId}/members`, { token: a.token, body: { email: b.email, role: 'owner' } });
  expectErr('add existing member (other role) 409 already_member', again, 409, 'already_member');
  const self = await req('POST', `/orgs/${orgId}/members`, { token: a.token, body: { email: a.email, role: 'staff' } });
  expectErr('add self 409 already_member', self, 409, 'already_member');
  const ghost = await req('POST', `/orgs/${orgId}/members`, { token: a.token, body: { email: `${uniq('g')}@example.com`, role: 'staff' } });
  expectErr('add unknown email 404', ghost, 404, 'not_found');
  const badRole = await req('POST', `/orgs/${orgId}/members`, { token: a.token, body: { email: c.email, role: 'admin' } });
  expectErr('add with bad role 400', badRole, 400, 'validation_error');
  const noRole = await req('POST', `/orgs/${orgId}/members`, { token: a.token, body: { email: c.email } });
  expectErr('add without role 400', noRole, 400, 'validation_error');
  const ghostBadRole = await req('POST', `/orgs/${orgId}/members`, { token: a.token, body: { email: `${uniq('g')}@example.com`, role: 'admin' } });
  note('unknown email + bad role (404 vs 400 precedence)', `${ghostBadRole.status}`);
  const staffAdd = await req('POST', `/orgs/${orgId}/members`, { token: b.token, body: { email: c.email, role: 'staff' } });
  expectErr('staff add member 403', staffAdd, 403, 'forbidden');
  const staffAddBad = await req('POST', `/orgs/${orgId}/members`, { token: b.token, body: { email: 5 } });
  expectErr('staff add member invalid body: 403 before 400', staffAddBad, 403, 'forbidden');
  const outAdd = await req('POST', `/orgs/${orgId}/members`, { token: c.token, body: { email: c.email, role: 'staff' } });
  expectErr('outsider add member 404', outAdd, 404, 'not_found');
  const staffList = await req('GET', `/orgs/${orgId}/members`, { token: b.token });
  check('staff can list members', staffList.status === 200 && staffList.json.items.length === 2, staffList.text);
  check('members oldest first', staffList.json.items[0].user.id === a.id && staffList.json.items[1].user.id === b.id);
  const outList = await req('GET', `/orgs/${orgId}/members`, { token: c.token });
  expectErr('outsider list members 404', outList, 404, 'not_found');
  const bOrgs = await req('GET', '/orgs', { token: b.token });
  check('staff sees org with role staff', bOrgs.json.items.some((o) => (o.id || o.org?.id) === orgId && o.role === 'staff'), bOrgs.text);

  const p = await req('PATCH', `/orgs/${orgId}/members/${b.id}`, { token: a.token, body: { role: 'owner' } });
  check('promote 200 {user, role}', p.status === 200 && p.json?.user?.id === b.id && p.json.role === 'owner', p.text);
  const p2 = await req('PATCH', `/orgs/${orgId}/members/${b.id}`, { token: a.token, body: { role: 'staff' } });
  check('demote (2 owners) 200', p2.status === 200 && p2.json.role === 'staff', p2.text);
  const pBad = await req('PATCH', `/orgs/${orgId}/members/${b.id}`, { token: a.token, body: { role: 'boss' } });
  expectErr('patch bad role 400', pBad, 400, 'validation_error');
  const pNone = await req('PATCH', `/orgs/${orgId}/members/${c.id}`, { token: a.token, body: { role: 'staff' } });
  expectErr('patch non-member 404', pNone, 404, 'not_found');
  const pNoneBad = await req('PATCH', `/orgs/${orgId}/members/${c.id}`, { token: a.token, body: { role: 'bad' } });
  expectErr('patch non-member with bad role: 404 before 400', pNoneBad, 404, 'not_found');
  const pStaff = await req('PATCH', `/orgs/${orgId}/members/${a.id}`, { token: b.token, body: { role: 'staff' } });
  expectErr('staff patch 403', pStaff, 403, 'forbidden');
  const pStaffNone = await req('PATCH', `/orgs/${orgId}/members/${c.id}`, { token: b.token, body: { role: 'staff' } });
  note('staff patch non-member (404 vs 403)', pStaffNone.status);
  const last = await req('PATCH', `/orgs/${orgId}/members/${a.id}`, { token: a.token, body: { role: 'staff' } });
  expectErr('demote last owner 409 last_owner', last, 409, 'last_owner');
  const lastSame = await req('PATCH', `/orgs/${orgId}/members/${a.id}`, { token: a.token, body: { role: 'owner' } });
  check('patch last owner to owner (no-op) 200', lastSame.status === 200, lastSame.text);
  const delLast = await req('DELETE', `/orgs/${orgId}/members/${a.id}`, { token: a.token });
  expectErr('remove last owner 409 last_owner', delLast, 409, 'last_owner');
  const dStaff = await req('DELETE', `/orgs/${orgId}/members/${a.id}`, { token: b.token });
  expectErr('staff delete 403', dStaff, 403, 'forbidden');
  const dNone = await req('DELETE', `/orgs/${orgId}/members/${c.id}`, { token: a.token });
  expectErr('delete non-member 404', dNone, 404, 'not_found');
  const dOut = await req('DELETE', `/orgs/${orgId}/members/${b.id}`, { token: c.token });
  expectErr('outsider delete 404', dOut, 404, 'not_found');
  const d = await req('DELETE', `/orgs/${orgId}/members/${b.id}`, { token: a.token });
  check('delete member 204', d.status === 204 && d.text === '', { s: d.status, t: d.text });
  const after = await req('GET', `/orgs/${orgId}`, { token: b.token });
  expectErr('removed member gets 404', after, 404, 'not_found');
  const d2 = await req('DELETE', `/orgs/${orgId}/members/${b.id}`, { token: a.token });
  expectErr('delete again 404', d2, 404, 'not_found');

  // concurrent mutual demotion
  await req('POST', `/orgs/${orgId}/members`, { token: a.token, body: { email: b.email, role: 'owner' } });
  let anyZero = false; const outcomes = [];
  for (let i = 0; i < 6; i++) {
    const [x, y] = await Promise.all([
      req('PATCH', `/orgs/${orgId}/members/${b.id}`, { token: a.token, body: { role: 'staff' } }),
      req('PATCH', `/orgs/${orgId}/members/${a.id}`, { token: b.token, body: { role: 'staff' } }),
    ]);
    outcomes.push(`${x.status}/${y.status}`);
    const ml = await req('GET', `/orgs/${orgId}/members`, { token: a.token });
    const owners = ml.json.items.filter((m) => m.role === 'owner');
    if (owners.length === 0) anyZero = true;
    // restore both to owner using whoever is still owner
    const ownerTok = owners[0]?.user.id === a.id ? a.token : b.token;
    await req('PATCH', `/orgs/${orgId}/members/${a.id}`, { token: ownerTok, body: { role: 'owner' } });
    await req('PATCH', `/orgs/${orgId}/members/${b.id}`, { token: ownerTok, body: { role: 'owner' } });
  }
  note('mutual demotion outcomes', outcomes.join(' '));
  check('mutual demotion never leaves zero owners', !anyZero, outcomes);
  check('mutual demotion: loser gets 409 last_owner (or 403)', outcomes.every((o) => o !== '200/200'), outcomes);
}

sec('Pagination');
{
  const u = await mkUser();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await mkOrg(u)).id);
  const p1 = await req('GET', '/orgs?limit=2', { token: u.token });
  check('limit=2 returns 2 + cursor', p1.json?.items?.length === 2 && typeof p1.json.next_cursor === 'string', p1.text.slice(0, 200));
  const p2 = await req('GET', `/orgs?limit=2&cursor=${encodeURIComponent(p1.json.next_cursor)}`, { token: u.token });
  const p3 = await req('GET', `/orgs?limit=2&cursor=${encodeURIComponent(p2.json.next_cursor)}`, { token: u.token });
  const got = [...p1.json.items, ...p2.json.items, ...p3.json.items].map((o) => o.id || o.org?.id);
  check('pages walk oldest first without dup/gap', JSON.stringify(got) === JSON.stringify(ids), { got, ids });
  check('last page next_cursor null', p3.json.next_cursor === null, p3.json.next_cursor);
  const exact = await req('GET', '/orgs?limit=5', { token: u.token });
  check('exact-fit page has next_cursor null', exact.json.items.length === 5 && exact.json.next_cursor === null, exact.json.next_cursor);
  note('exact-fit next_cursor', exact.json.next_cursor);
  for (const l of ['0', '-1', 'abc', '1.5', '']) {
    const r = await req('GET', `/orgs?limit=${l}`, { token: u.token });
    if (l === '') note('limit= (empty)', r.status); else if (l === '0' || l === '-1') expectErr(`limit=${l} 400`, r, 400, 'validation_error'); else { note(`limit=${l}`, r.status); check(`limit=${l} is 400`, r.status === 400, r.status); }
  }
  const big = await req('GET', '/orgs?limit=1000', { token: u.token });
  check('limit=1000 treated as 100 (200)', big.status === 200 && big.json.items.length === 5, big.status);
  const l101 = await req('GET', '/orgs?limit=101', { token: u.token });
  check('limit=101 200', l101.status === 200);
  const bc = await req('GET', '/orgs?cursor=not-a-real-cursor', { token: u.token });
  expectErr('unknown cursor 400', bc, 400, 'validation_error');
  const bc2 = await req('GET', '/orgs?cursor=' + encodeURIComponent(Buffer.from('{"id":"x"}').toString('base64')), { token: u.token });
  expectErr('forged base64 cursor 400', bc2, 400, 'validation_error');
  const tampered = p1.json.next_cursor.slice(0, -2) + (p1.json.next_cursor.slice(-2) === 'AA' ? 'BB' : 'AA');
  const bc3 = await req('GET', '/orgs?cursor=' + encodeURIComponent(tampered), { token: u.token });
  check('tampered cursor 400', bc3.status === 400, { s: bc3.status, c: p1.json.next_cursor });
  note('cursor sample', p1.json.next_cursor);
  const ec = await req('GET', '/orgs?cursor=', { token: u.token });
  note('empty cursor', ec.status);
  // cursor from another list
  const ev = await req('GET', '/events?limit=1');
  if (ev.json?.next_cursor) {
    const cross = await req('GET', '/orgs?cursor=' + encodeURIComponent(ev.json.next_cursor), { token: u.token });
    note('cursor issued by a different list endpoint', cross.status);
  }
  const noAuthBadLimit = await req('GET', '/orgs?limit=0');
  expectErr('401 before 400 on list', noAuthBadLimit, 401, 'unauthenticated');
}
summary();
