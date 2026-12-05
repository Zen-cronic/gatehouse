import { randomBytes } from 'node:crypto';
// Ticket transfers, scenarios 4 and 5: odd to_email values and mass assignment.
// Run: BASE_URL=http://localhost:8190 node security/transfers-input.mjs
import {
  api, registerUser, record, summary, st, cut, transfer, getTicket, checkIn, ownerView,
  makeWorld, buy, uniq,
} from './transfers-lib.mjs';
import { exportCsv } from '../tests/helpers/door.mjs';

const world = await makeWorld({ teams: false, quantity: 400 });
const { owner, org, event } = world;
const holder = await registerUser({ name: 'Evangelina Dragomir' });
const recipient = await registerUser({ name: 'Thelonius Varga' });

// A pool of fresh tickets, all held by `holder`.
const pool = [];
async function fresh() {
  if (pool.length === 0) pool.push(...(await buy(world, holder, 40)).tickets);
  return pool.shift();
}
// Shows control characters and length without printing a wall of text.
const show = (v) => {
  const s = JSON.stringify(v);
  return s === undefined ? 'undefined' : s.length > 70 ? `${s.slice(0, 40)}…(${s.length} chars)` : s;
};

// Sends one odd value on a fresh ticket and reports what the server did with it.
// expect: 'reject' (must be 400), 'either' (400, or 200 with a clean stored address), 'accept'.
async function tryEmail(id, label, value, expect, { raw } = {}) {
  const t = await fresh();
  const res = raw !== undefined ? await transfer(holder.token, t.id, raw) : await transfer(holder.token, t.id, { to_email: value });
  const row = await ownerView(world, t.id);
  const changed = row.holder_email !== t.holder_email || row.transfer_count !== 0 || row.code !== t.code;
  const stored = row.holder_email;
  const clean = typeof stored === 'string' && !/[\s\u0000-\u001f\u007f<>,;]/.test(stored) && stored.length <= 254;
  let ok;
  if (res.status >= 500) ok = false;
  else if (expect === 'reject') ok = res.status === 400 && !changed;
  else if (expect === 'accept') ok = res.status === 200 && clean;
  else ok = (res.status === 400 && !changed) || (res.status === 200 && clean);
  record(id, ok, `to_email ${label}`, `sent ${raw !== undefined ? show(raw) : show(value)} -> ${st(res)}${res.status === 200 ? `, stored holder_email ${show(stored)}, count ${row.transfer_count}` : `, ticket changed: ${changed}`}`);
  if (res.status !== 200 && !changed) pool.unshift(t);
  return { res, row, ticket: t };
}

const own = holder.email;
const [local, domain] = own.split('@');
const target = () => `${uniq('to')}@example.org`;

// Own address in other forms
await tryEmail('S4.self1', "holder's own address", own, 'reject');
await tryEmail('S4.self2', "holder's own address, upper case", own.toUpperCase(), 'reject');
await tryEmail('S4.self3', "holder's own address, mixed case", `${local.slice(0, 3).toUpperCase()}${local.slice(3)}@${domain.replace('example', 'ExAmPlE')}`, 'reject');
await tryEmail('S4.self4', "holder's own address with spaces around", `  ${own}  `, 'reject');
await tryEmail('S4.self5', "holder's own address, upper case with a trailing tab and newline", `${own.toUpperCase()}\t\n`, 'reject');
await tryEmail('S4.self6', "holder's own address with a trailing dot on the domain", `${own}.`, 'either');
await tryEmail('S4.self7', "holder's own address in full-width letters", [...own].map((ch) => (/[a-z]/.test(ch) ? String.fromCharCode(ch.charCodeAt(0) + 0xfee0) : ch)).join(''), 'either');
await tryEmail('S4.self8', "holder's own address with a zero-width space", `${local}​@${domain}`, 'either');

// Length
await tryEmail('S4.long1', '320 chars (long local part)', `${'a'.repeat(308)}@example.org`, 'reject');
await tryEmail('S4.long2', '300+ chars (long domain labels)', `amelie@${Array.from({ length: 6 }, () => 'b'.repeat(60)).join('.')}.org`, 'reject');
await tryEmail('S4.long3', '100,000 chars', `${'c'.repeat(100000)}@example.org`, 'reject');
{
  const t = await fresh();
  const big = await transfer(holder.token, t.id, { to_email: `${'d'.repeat(3 * 1024 * 1024)}@example.org` });
  record('S4.long4', big.status === 400 || big.status === 413, '3 MB to_email is a 400 or 413, never a 500', st(big));
  pool.unshift(t);
}

// Unicode
await tryEmail('S4.uni1', 'unicode local part', 'zoë.müller@example.org', 'either');
await tryEmail('S4.uni2', 'unicode domain', 'ines@bücher.example', 'either');
await tryEmail('S4.uni3', 'emoji local part', '🎟️@example.org', 'either');
await tryEmail('S4.uni4', 'right-to-left override in the local part', 'ab‮gro.elpmaxe@example.org', 'either');
await tryEmail('S4.uni5', 'a NUL byte', 'ines\u0000@example.org', 'reject');
await tryEmail('S4.uni6', 'a lone surrogate', 'ines\ud800@example.org', 'reject');

// CR/LF and header injection
await tryEmail('S4.crlf1', 'CRLF plus a Bcc header', `${target()}\r\nBcc: someone-else@example.net`, 'reject');
await tryEmail('S4.crlf2', 'LF plus a Subject header', `${target()}\nSubject: free tickets`, 'reject');
await tryEmail('S4.crlf3', 'a trailing LF', `${target()}\n`, 'either');
await tryEmail('S4.crlf4', 'a trailing CRLF', `${target()}\r\n`, 'either');
await tryEmail('S4.crlf5', 'URL-encoded CRLF', `${uniq('to')}%0d%0aBcc:x@example.net@example.org`, 'either');
await tryEmail('S4.crlf6', 'two addresses with a comma', `${target()},${target()}`, 'reject');
await tryEmail('S4.crlf7', 'two addresses with a semicolon', `${target()};${target()}`, 'reject');
await tryEmail('S4.crlf8', 'display-name form', `Mallory <${target()}>`, 'reject');
await tryEmail('S4.crlf9', 'angle brackets and script', '<script>alert(1)</script>@example.org', 'reject');
await tryEmail('S4.crlf10', 'quoted local part with a space', '"very odd"@example.org', 'either');

// Wrong types
await tryEmail('S4.type1', 'an array with one address', [target()], 'reject');
await tryEmail('S4.type2', 'an array with two addresses', [target(), target()], 'reject');
await tryEmail('S4.type3', 'a number', 12345, 'reject');
await tryEmail('S4.type4', 'null', null, 'reject');
await tryEmail('S4.type5', 'true', true, 'reject');
await tryEmail('S4.type6', 'an object', { $ne: '' }, 'reject');
await tryEmail('S4.type7', 'an object with toString', { toString: 'x@example.org' }, 'reject');
await tryEmail('S4.type8', 'an empty string', '', 'reject');
await tryEmail('S4.type9', 'only spaces', '   ', 'reject');
await tryEmail('S4.type10', 'missing', undefined, 'reject', { raw: {} });
await tryEmail('S4.type11', 'body is an array', undefined, 'reject', { raw: [{ to_email: target() }] });
await tryEmail('S4.type12', 'body is a JSON string', undefined, 'reject', { raw: '"x@example.org"' });
await tryEmail('S4.type13', 'body is broken JSON', undefined, 'reject', { raw: '{"to_email": "x@example.org"' });
await tryEmail('S4.type14', 'duplicate to_email keys (own address last)', undefined, 'either', { raw: `{"to_email":"${target()}","to_email":"${own}"}` });
await tryEmail('S4.type15', 'no @', 'plainaddress', 'reject');
await tryEmail('S4.type16', 'no domain', 'ines@', 'reject');
await tryEmail('S4.type17', 'no local part', '@example.org', 'reject');

// Extra spaces around a good address: trimmed or refused, never stored with the spaces.
{
  const to = recipient.email;
  const out = await tryEmail('S4.space1', 'a registered address with spaces around', `  ${to}  `, 'either');
  if (out.res.status === 200) {
    const sees = await getTicket(recipient.token, out.ticket.id);
    record('S4.space2', sees.status === 200 && out.row.holder_email === to, 'the trimmed recipient is the holder', `recipient read ${st(sees)}, stored equals the address: ${out.row.holder_email === to}`);
  }
  await tryEmail('S4.space3', 'a space inside the address', `ines ${uniq('x')}@example.org`, 'reject');
  const up = await tryEmail('S4.case1', 'a registered address in upper case', to.toUpperCase(), 'accept');
  if (up.res.status === 200) {
    const sees = await getTicket(recipient.token, up.ticket.id);
    const list = await api('GET', '/api/me/tickets?limit=100', { token: recipient.token });
    record('S4.case2', sees.status === 200 && list.body.items.some((x) => x.id === up.ticket.id), 'the recipient holds a ticket sent to the upper-case form of their address', `read ${st(sees)}, stored ${show(up.row.holder_email)}`);
    const old = await getTicket(holder.token, up.ticket.id);
    record('S4.case3', old.status === 404, 'the sender lost it', st(old));
  }
}

// Spreadsheet formulas in the address: the CSV export must stay safe.
{
  const tricky = [`=1+1${uniq('f')}@example.org`, `+${uniq('f')}@example.org`, `-${uniq('f')}+1@example.org`];
  const stored = [];
  for (const value of tricky) {
    const out = await tryEmail('S4.csv', `starting with ${JSON.stringify(value[0])} (formula trigger)`, value, 'either');
    if (out.res.status === 200) stored.push(out.row.holder_email);
  }
  if (stored.length) {
    const csv = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: owner.token });
    const cells = csv.text.split(/\r?\n/).flatMap((line) => line.split(',')).map((c) => c.replace(/^"|"$/g, ''));
    const raw = stored.filter((s) => cells.includes(s));
    record('S4.csv2', csv.status === 200 && raw.length === 0, 'CSV export neutralises a holder address that starts with = + or -', `${st(csv)}, addresses stored ${stored.length}, exported as a bare formula cell ${raw.length}`);
  } else record('S4.csv2', null, 'no formula-style address was accepted, nothing to export', '');
}

// A double quote in the address must not break the CSV row apart.
{
  const t = await fresh();
  const to = `ines"${uniq('q')}"x@example.org`;
  const r = await transfer(holder.token, t.id, { to_email: to });
  if (r.status === 200) {
    const csv = await exportCsv(owner.token, org.id, event.id);
    const header = csv.rows[0];
    const row = csv.rows.find((cells) => cells[0] === t.id);
    record('S4.csv3', !!row && row.length === header.length && row[header.indexOf('email')] === to, 'an address with double quotes stays one well-formed CSV cell', `columns ${row?.length}/${header.length}, email cell equals the address: ${row?.[header.indexOf('email')] === to}`);
  } else {
    record('S4.csv3', r.status === 400, 'an address with double quotes is refused', st(r));
    pool.unshift(t);
  }
}

// Scenario 5: mass assignment
{
  const t = await fresh();
  const to = recipient.email;
  const evil = `${uniq('evil')}@example.org`;
  const planted = 'PLANTEDCODEplantedcode0123456789AB';
  const body = {
    to_email: to, holder_email: evil, code: planted, transfer_count: -10, status: 'checked_in',
    id: '00000000-0000-4000-8000-000000000000', order_id: '00000000-0000-4000-8000-000000000001',
    event_id: '00000000-0000-4000-8000-000000000002', ticket_type_id: '00000000-0000-4000-8000-000000000003',
    price_cents: 0, price_paid_cents: 0, fee_cents: 0, tax_cents: 0, refunded_cents: 999999,
    holder_name: 'Planted Name', seat: 'ZZ-99', checked_in_at: '2026-01-01T00:00:00Z', created_at: '2020-01-01T00:00:00Z',
    from_email: evil, user_id: owner.user.id, org_id: org.id,
  };
  const res = await transfer(holder.token, t.id, body);
  const row = await ownerView(world, t.id);
  if (res.status === 400) {
    record('S5.a', row.holder_email === t.holder_email && row.transfer_count === 0 && row.code === t.code, 'extra fields are refused with 400 and nothing changes', st(res));
  } else {
    const same = (k) => JSON.stringify(row[k]) === JSON.stringify(t[k]);
    const keep = ['id', 'order_id', 'event_id', 'ticket_type_id', 'price_cents', 'price_paid_cents', 'fee_cents', 'tax_cents', 'refunded_cents', 'holder_name', 'seat', 'checked_in_at', 'created_at'].filter((k) => k in t);
    const drift = keep.filter((k) => !same(k));
    record('S5.a', res.status === 200 && row.holder_email === to && row.transfer_count === 1 && row.status === 'valid' && row.code !== planted && row.code !== t.code && drift.length === 0,
      'extra fields (holder_email, code, transfer_count, status and 15 more) take no effect',
      `${st(res)}, holder is to_email: ${row.holder_email === to}, transfer_count ${row.transfer_count}, status ${row.status}, code is planted: ${row.code === planted}, code is new: ${row.code !== t.code}, fields that drifted: ${drift.join(',') || 'none'}`);
    const door = await checkIn(owner.token, org.id, event.id, planted);
    record('S5.b', door.status === 404, 'the planted code does not check in', st(door));
    const evilSees = await ownerView(world, t.id);
    record('S5.c', evilSees.holder_email !== evil, 'the planted holder_email is not the holder', `holder is the planted address: ${evilSees.holder_email === evil}`);
  }
}
{
  // Each field on its own, next to a good to_email: refused, or accepted with no effect.
  const singles = [
    ['holder_email', `${uniq('evil')}@example.org`], ['code', 'SINGLECODEsinglecode0123456789ABC'], ['transfer_count', 0],
    ['transfer_count', -1], ['status', 'void'], ['status', 'checked_in'], ['transferCount', 0], ['holderEmail', `${uniq('evil')}@example.org`],
  ];
  for (const [field, value] of singles) {
    const t = await fresh();
    const to = `${uniq('to')}@example.org`;
    const r = await transfer(holder.token, t.id, { to_email: to, [field]: value });
    const row = await ownerView(world, t.id);
    const untouched = row.holder_email === t.holder_email && row.transfer_count === 0 && row.code === t.code && row.status === 'valid';
    const noEffect = row.holder_email === to && row.transfer_count === 1 && row.status === 'valid' && row.code !== value && row.code !== t.code;
    record('S5.d', (r.status === 400 && untouched) || (r.status === 200 && noEffect), `extra field ${field}: ${JSON.stringify(value).slice(0, 24)} takes no effect`,
      `${st(r)}, holder ${row.holder_email === to ? 'is to_email' : row.holder_email === t.holder_email ? 'unchanged' : 'UNEXPECTED'}, transfer_count ${row.transfer_count}, status ${row.status}`);
    if (r.status !== 200) pool.unshift(t);
  }
  // The limit holds on a plain chain, and extra fields do not reopen it at the limit.
  const t = await fresh();
  const hops = [];
  let from = holder;
  let to = recipient;
  for (let i = 0; i < 4; i += 1) {
    const r = await transfer(from.token, t.id, { to_email: to.email });
    hops.push(st(r));
    if (r.status === 200) [from, to] = [to, from];
  }
  const reopen = await transfer(from.token, t.id, { to_email: to.email, transfer_count: 0 });
  const row = await ownerView(world, t.id);
  record('S5.h', row.transfer_count === 3 && hops[3] === '409 transfer_limit_reached' && reopen.status !== 200,
    'limit of 3 holds on a plain chain, and transfer_count: 0 in the body at the limit does not reopen it', `hops ${hops.join(' | ')}, with transfer_count: 0 at the limit ${st(reopen)}, final transfer_count ${row.transfer_count}`);
}
// Which characters the address check lets through (RFC 5322 forbids < > ( ) [ ] \ , ; : " and spaces unquoted).
{
  const let_through = [];
  for (const ch of ['<', '>', '(', ')', '[', ']', '\\', ':', '"', "'", '`', '&', '|', '/', '{', '}', '%', '$', '!', '#', '*', '?', '^', '~', '=']) {
    const t = await fresh();
    const r = await transfer(holder.token, t.id, { to_email: `ines${ch}${uniq('c')}@example.org` });
    if (r.status === 200) let_through.push(ch);
    else pool.unshift(t);
  }
  const forbidden = let_through.filter((c) => '<>()[]\\:"'.includes(c));
  record('S4.chars', forbidden.length === 0, 'characters RFC 5322 forbids in an unquoted local part are refused', `accepted in the local part: ${let_through.join(' ')}; of those, forbidden by RFC 5322: ${forbidden.join(' ') || 'none'}`);
  const domainProbe = [];
  for (const d of ['exa<b>mple.org', 'exa_mple.org', 'example', '-example.org', 'example..org', '[127.0.0.1]', 'localhost']) {
    const t = await fresh();
    const r = await transfer(holder.token, t.id, { to_email: `${uniq('d')}@${d}` });
    domainProbe.push(`${d} -> ${r.status}`);
    if (r.status !== 200) pool.unshift(t);
  }
  record('S4.dom', null, 'odd domains', domainProbe.join(', '));
  const reg = await api('POST', '/api/auth/register', { body: { email: `<b>${uniq('r')}</b>@example.org`, password: `pw-${randomBytes(12).toString('hex')}`, name: 'Hortensia Belisario' } });
  record('S4.reg', null, 'the same kind of address at registration (for comparison)', st(reg));
}
{
  // Other places a field could slip in: query string, nested object, prototype keys.
  const t = await fresh();
  const to = `${uniq('to')}@example.org`;
  const r = await api('POST', `/api/tickets/${t.id}/transfer?transfer_count=-5&code=QUERYCODEquerycode0123456789ABCD&holder_email=q@example.org&status=void`, {
    token: holder.token,
    body: `{"to_email":"${to}","ticket":{"transfer_count":-5,"code":"NESTEDCODEnestedcode0123456789AB","status":"void"},"__proto__":{"transfer_count":-5,"status":"void"},"constructor":{"prototype":{"status":"void"}}}`,
  });
  const row = await ownerView(world, t.id);
  const okState = r.status === 400
    ? row.transfer_count === 0 && row.holder_email === t.holder_email
    : r.status === 200 && row.transfer_count === 1 && row.holder_email === to && row.status === 'valid' && !/^(QUERY|NESTED)/.test(row.code);
  record('S5.e', okState, 'query-string, nested and __proto__ fields take no effect', `${st(r)}, holder is to_email: ${row.holder_email === to}, transfer_count ${row.transfer_count}, status ${row.status}`);
  const probe = await api('GET', '/api/health');
  record('S5.f', probe.status === 200 && probe.body?.status === 'ok', 'the app is still healthy after the __proto__ body', st(probe));
}
{
  // A form-encoded or text body must not be read as a transfer.
  const t = await fresh();
  const r1 = await api('POST', `/api/tickets/${t.id}/transfer`, { token: holder.token, body: `to_email=${encodeURIComponent(recipient.email)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const r2 = await api('POST', `/api/tickets/${t.id}/transfer`, { token: holder.token, body: JSON.stringify({ to_email: recipient.email }), headers: { 'content-type': 'text/plain' } });
  const row = await ownerView(world, t.id);
  record('S5.g', r1.status < 500 && r2.status < 500, 'form-encoded and text/plain bodies never cause a 500', `form ${st(r1)}, text/plain ${st(r2)}, transfer_count now ${row.transfer_count}`);
}

summary('transfers-input');
void cut;
