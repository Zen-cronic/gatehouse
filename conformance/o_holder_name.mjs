// The holder shown after a transfer, as ruled on 2026-12-05: a transferred ticket's
// holder name is empty in every view, whether or not the recipient has an account;
// the previous holder's name never appears and a search for it does not match. Also:
// `to_email` is valid exactly when registration accepts the same string.
import { api, reg, setup, buy, uniq, check, expect, summary } from './lib.mjs';
const X = (tok, id, to) => api('POST', `/api/tickets/${id}/transfer`, { token: tok, body: { to_email: to } });
const { owner, org, event, ticketType } = await setup({ quantity: 40, max_per_order: 30 });
const BUYER = 'Beatrix Quillfeather'; const b = await reg(BUYER); const acct = await reg('Rowan Ashdown');
const tk = (await buy(b.token, event.id, ticketType.id, 20)).tickets; const noacct = `${uniq('noacct')}@example.com`;
const x1 = await X(b.token, tk[0].id, noacct); const x2 = await X(b.token, tk[1].id, acct.email); expect('transfer to an address with no account', x1, 200); expect('transfer to an account', x2, 200);
check('1. transfer answers: holder_name empty for both', x1.body?.ticket?.holder_name === '' && x2.body?.ticket?.holder_name === '', JSON.stringify([x1.body?.ticket?.holder_name, x2.body?.ticket?.holder_name]));
const E = `/api/orgs/${org.id}/events/${event.id}`; const at = (await api('GET', `${E}/attendees?limit=100`, { token: owner.token })).body.items;
const an = at.find((a) => a.holder_email === noacct); const aa = at.find((a) => a.holder_email === acct.email);
check('2. attendee list: current holder email with an empty name, for both', an?.holder_name === '' && aa?.holder_name === '', JSON.stringify([an?.holder_name, aa?.holder_name]));
const q = (await api('GET', `${E}/attendees?q=${encodeURIComponent('Quillfeather')}&limit=100`, { token: owner.token })).body.items;
check('3. a search for the previous holder\'s name matches neither transferred ticket', !q.some((a) => a.id === tk[0].id || a.id === tk[1].id) && q.length === 18, `${q.length} matches`);
const qa = (await api('GET', `${E}/attendees?q=${encodeURIComponent('Ashdown')}`, { token: owner.token })).body.items; check('   and a search for the recipient\'s account name matches nothing', qa.length === 0, `${qa.length} matches`);
const csv = (await api('GET', `${E}/attendees.csv`, { token: owner.token })).text.split('\r\n').filter(Boolean); const rn = csv.find((l) => l.includes(noacct)); const ra = csv.find((l) => l.includes(acct.email));
check('4. export rows: new holder email, empty name', rn?.startsWith(`${tk[0].id},${noacct},,`) && ra?.startsWith(`${tk[1].id},${acct.email},,`), JSON.stringify([rn?.split(',').slice(1, 3), ra?.split(',').slice(1, 3)]));
check('   the previous holder\'s name is on no transferred row; the account name is nowhere', ![rn, ra].some((l) => l.includes(BUYER)) && !csv.some((l) => l.includes('Rowan Ashdown')));
const mt = (await api('GET', '/api/me/tickets', { token: acct.token })).body.items[0]; const gt = await api('GET', `/api/tickets/${tk[1].id}`, { token: acct.token });
check('   the new holder\'s own reads show an empty name too', mt?.holder_name === '' && gt.body?.ticket?.holder_name === '', JSON.stringify([mt?.holder_name, gt.body?.ticket?.holder_name]));
const od = (await api('GET', `/api/orders/${tk[0].order_id}`, { token: b.token })).body.tickets.filter((t) => t.id === tk[0].id || t.id === tk[1].id);
check('   the buyer\'s order read shows the passed-on tickets with an empty name', od.length === 2 && od.every((t) => t.holder_name === ''), JSON.stringify(od.map((t) => t.holder_name)));
check('   tickets that were not transferred keep the buyer\'s name', at.filter((a) => a.holder_name === BUYER).length === 18);
// one email rule: to_email is valid exactly when registration accepts the same string
const u = uniq('odd'); const forms = [`${u}.a..b@example.com`, `.${u}@example.com`, `${u}.@example.com`, `<${u}>@example.com`, `${u}@-lead.example.com`, `${u}@[127.0.0.1]`, `${u}@exa/mple.com`, `${u}`, `${u}@example`, `"${u}"@example.com`, `${u}+tag@example.com`, `${u.toUpperCase()}@Example.COM`, ` ${u}s@example.com`, `${u}@exam ple.com`, `${u}@@example.com`, `${u}!#$%&'*+/=?^_{|}~-@example.com`];
const diff = [];
for (let i = 0; i < forms.length; i++) { const f = forms[i]; const t = await X(b.token, tk[2 + i].id, f); const r = await api('POST', '/api/auth/register', { body: { email: f, password: 'longer-than-ten', name: 'Odette Formby' } });
  const tOk = t.status === 200; const rOk = r.status === 201; if (tOk !== rOk || (!tOk && t.status !== 400) || (!rOk && r.status !== 400)) diff.push(`${JSON.stringify(f.replace(u, 'U'))}: transfer ${t.status}, register ${r.status}`); }
check(`to_email is accepted exactly when registration accepts the same string (${forms.length} forms)`, diff.length === 0, diff.join('; '));
summary();
