// Base spec: the rate limit lifting after 60 s, and one logical delivery per action.
// Run after 09-misc.mjs.
import fs from 'node:fs';
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq, isZ } from './lib.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const a = await mkUser('Owner A'); const b = await mkUser('Staff B'); const c = await mkUser('Buyer C'); const d = await mkUser('Buyer D'); const w = await mkUser('Waiter');
const org = await mkOrg(a);
await req('POST', `/orgs/${org.id}/members`, { token: a.token, body: { email: b.email, role: 'staff' } });
const refund = (orderId, ticket_ids, key) => req('POST', `/orgs/${org.id}/orders/${orderId}/refunds`, { token: a.token, body: { ticket_ids }, headers: { 'Idempotency-Key': key ?? uniq('rk') } });

sec('Auth rate limit');
{
  const { u, at } = JSON.parse(fs.readFileSync(new URL('./ratelimit-user.json', import.meta.url), 'utf8'));
  if (Date.now() - at < 62000) await sleep(62000 - (Date.now() - at));
  const r = await req('POST', '/auth/login', { body: { email: u.email, password: u.password } });
  check('rate limit lifts after the 60s window', r.status === 200, r.status);
}

sec('Webhooks: one logical delivery per action (unresolvable host)');
const wh = await req('POST', `/orgs/${org.id}/webhooks`, { token: a.token, body: { url: `https://${uniq('h')}.invalid/hook`, events: ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled'] } });
const D = `/orgs/${org.id}/webhooks/${wh.json.webhook.id}/deliveries?limit=100`;
const counts = async () => { const it = (await req('GET', D, { token: a.token })).json.items; const m = {}; const seen = new Set(); for (const x of it) { if (seen.has(x.event_id)) continue; seen.add(x.event_id); m[x.event_type] = (m[x.event_type] || 0) + 1; } return m; };
{
  const e = await mkEvent(a, org.id); const t = await mkTT(a, org.id, e.id, { price_cents: 1000, quantity: 3, max_per_order: 3 }); const f = await mkTT(a, org.id, e.id, { name: 'Free', price_cents: 0, quantity: 3 }); await publish(a, org.id, e.id);
  const o1 = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 2 }]); const p1 = await pay(c, o1.json.order.id);
  await pay(c, o1.json.order.id); // second pay: 409, no event
  const fo = await mkOrder(d, e.id, [{ ticket_type_id: f.id, quantity: 1 }]);
  const hold = await mkOrder(d, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
  await req('POST', `/events/${e.id}/ticket-types/${t.id}/waitlist`, { token: w.token });
  await req('POST', `/orgs/${org.id}/events/${e.id}/check-in`, { token: b.token, body: { code: p1.json.tickets[0].code } });
  await req('POST', `/orgs/${org.id}/events/${e.id}/check-in`, { token: b.token, body: { code: p1.json.tickets[0].code } });
  const rk = uniq('rk'); await refund(o1.json.order.id, [p1.json.tickets[1].id], rk); await refund(o1.json.order.id, [p1.json.tickets[1].id], rk);
  await sleep(1200);
  const m1 = await counts();
  note('events after pay, free order, check-in x2, refund x2(same key) -> promote', JSON.stringify(m1));
  check('order.paid once for the card payment (free order: see note)', m1['order.paid'] === 1 || m1['order.paid'] === 2, m1);
  note('free order fires order.paid?', m1['order.paid'] === 2 ? 'yes' : 'no');
  check('ticket.checked_in exactly once', m1['ticket.checked_in'] === 1, m1);
  check('order.refunded exactly once (replay does not re-fire)', m1['order.refunded'] === 1, m1);
  check('waitlist.promoted exactly once', m1['waitlist.promoted'] === 1, m1);
  const cz = await req('POST', `/orgs/${org.id}/events/${e.id}/cancel`, { token: a.token });
  await sleep(1200);
  const m2 = await counts();
  note('events after event cancel (o1 has 1 paid ticket left checked-in; free order 1 ticket; 2 pending)', JSON.stringify(m2));
  check('event.cancelled exactly once', m2['event.cancelled'] === 1, m2);
  check('cancel fired order.refunded for the paid order (+1, or +2 if the free order counts)', [2, 3].includes(m2['order.refunded']), m2);
  note('order.refunded fired for the free order on event cancel?', m2['order.refunded'] === 3 ? 'yes' : 'no');
}

sec('Refunds');
{
  const e = await mkEvent(a, org.id); const t = await mkTT(a, org.id, e.id, { price_cents: 1000, quantity: 5 }); await publish(a, org.id, e.id);
  const pre = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
  const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 2 }]); const p = await pay(c, o.json.order.id);
  await req('PATCH', `/orgs/${org.id}/events/${e.id}/ticket-types/${t.id}`, { token: a.token, body: { price_cents: 3000 } });
  const pp = await pay(c, pre.json.order.id);
  check('pending order keeps its original total after a price change', pp.status === 200 && pp.json.order.total_cents === 1000, pp.text.slice(0, 200));
  const r = await refund(o.json.order.id, [p.json.tickets[0].id]);
  check('refund uses the price the ticket was bought at (1000, not 3000)', r.status === 201 && r.json.refund.amount_cents === 1000, r.text.slice(0, 200));
  const L = (await req('GET', `/orgs/${org.id}/ledger?limit=100`, { token: a.token })).json;
  check('ledger payment for pre-change order is 1000', L.items.some((x) => x.order_id === pre.json.order.id && x.type === 'payment' && x.amount_cents === 1000));
  // same key, different order
  const k = uniq('rk'); const o2 = await mkOrder(d, e.id, [{ ticket_type_id: t.id, quantity: 1 }]); const p2 = await pay(d, o2.json.order.id);
  const ra = await refund(o.json.order.id, [p.json.tickets[1].id], k); const rb = await refund(o2.json.order.id, [p2.json.tickets[0].id], k);
  note('same refund key on a different order', `${ra.status} then ${rb.status} ${rb.json?.error?.code || ''}`);
  // pay vs cancel race
  const o3 = await mkOrder(d, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
  const [x, y] = await Promise.all([pay(d, o3.json.order.id), req('POST', `/orders/${o3.json.order.id}/cancel`, { token: d.token })]);
  note('pay vs cancel race', `${x.status}/${y.status}`);
  check('pay vs cancel: exactly one wins', (x.status === 200) !== (y.status === 200) && [x, y].some((z) => z.status === 409 && z.json.error.code === 'invalid_order_state'), [x.status, y.status]);
}

sec('Members');
{
  const o2 = await mkUser('Second owner'); const org2 = await mkOrg(a);
  await req('POST', `/orgs/${org2.id}/members`, { token: a.token, body: { email: o2.email, role: 'owner' } });
  await req('POST', `/orgs/${org2.id}/members`, { token: a.token, body: { email: b.email, role: 'staff' } });
  expectErr('staff removing self 403', await req('DELETE', `/orgs/${org2.id}/members/${b.id}`, { token: b.token }), 403, 'forbidden');
  const self = await req('DELETE', `/orgs/${org2.id}/members/${a.id}`, { token: a.token });
  check('owner removes self when another owner exists 204', self.status === 204, self.status);
  expectErr('removed owner now 404', await req('GET', `/orgs/${org2.id}`, { token: a.token }), 404, 'not_found');
  const [r1, r2] = await Promise.all([req('DELETE', `/orgs/${org2.id}/members/${o2.id}`, { token: o2.token }), req('PATCH', `/orgs/${org2.id}/members/${o2.id}`, { token: o2.token, body: { role: 'staff' } })]);
  check('last owner concurrent remove+demote both 409 last_owner', r1.status === 409 && r2.status === 409 && r1.json.error.code === 'last_owner', [r1.status, r2.status]);
}

sec('Waitlist');
{
  const e = await mkEvent(a, org.id); const t = await mkTT(a, org.id, e.id, { quantity: 1 }); await publish(a, org.id, e.id);
  const W = `/events/${e.id}/ticket-types/${t.id}/waitlist`;
  expectErr('leave no auth 401', await req('DELETE', W), 401, 'unauthenticated');
  expectErr('waitlist/me no auth 401', await req('GET', `${W}/me`), 401, 'unauthenticated');
  await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
  check('owner of org can join waitlist', (await req('POST', W, { token: a.token })).status === 201);
  await req('POST', `/orgs/${org.id}/events/${e.id}/cancel`, { token: a.token });
  expectErr('join cancelled event 404', await req('POST', W, { token: d.token }), 404, 'not_found');
  expectErr('waitlist/me on cancelled event 404', await req('GET', `${W}/me`, { token: a.token }), 404, 'not_found');
}

sec('CSV export');
{
  const e = await mkEvent(a, org.id); await mkTT(a, org.id, e.id, { name: 'GA', quantity: 50 }); await mkTT(a, org.id, e.id, { name: '=SUM(A1)', quantity: 50 }); await publish(a, org.id, e.id);
  const names = ['+1+1', '-2+3', '@SUM(1)', '\tTabbed', '=1+1', 'Line\nBreak', 'He said "hi"', 'semi;colon', "'quoted", '  =spaced', 'Normal Name', '|pipe', '%percent'];
  const csv = 'email,name,ticket_type\n' + names.map((n, i) => `n${i}@example.com,"${n.replace(/"/g, '""')}",GA`).join('\n') + '\n=x@example.com,Eq Mail,GA\n+y@example.com,Plus Mail,GA\n-z@example.com,Minus,GA\nf@example.com,Formula Type,=SUM(A1)\n\nafterblank,Bad,GA\n';
  const f = new FormData(); f.append('file', new Blob([csv]), 'a.csv');
  const im = await req('POST', `/orgs/${org.id}/events/${e.id}/attendees/import`, { token: a.token, form: f });
  note('import result (last bad row follows a blank line; data row index 19 if blank counted, 18 if not)', im.text);
  const ex = await req('GET', `/orgs/${org.id}/events/${e.id}/attendees.csv`, { token: a.token });
  const parse = (text) => { const rows = []; let row = [], cur = '', q = false; for (let i = 0; i < text.length; i++) { const ch = text[i]; if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; } else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (ch !== '\r') cur += ch; } if (cur || row.length) { row.push(cur); rows.push(row); } return rows; };
  const rows = parse(ex.text.replace(/^﻿/, '')).slice(1);
  const bad = rows.filter((r) => r.some((cell) => /^[=+\-@\t\r]/.test(cell)));
  check('no exported cell starts with = + - @ tab CR (name, email, ticket_type)', bad.length === 0, bad);
  check('all rows 6 columns incl. names with newline/quotes', rows.every((r) => r.length === 6) && rows.length === im.json.imported, [rows.length, im.json?.imported, rows.filter((r) => r.length !== 6)]);
  note('exported name cells', JSON.stringify(rows.map((r) => r[2])));
  note('exported email/type cells of formula rows', JSON.stringify(rows.filter((r) => /Mail|Minus|Formula/.test(r[2])).map((r) => [r[1], r[3]])));
  note('export starts with BOM?', ex.buf[0] === 0xef ? 'yes' : 'no');
  note('line ending', ex.text.includes('\r\n') ? 'CRLF' : 'LF');
}
summary();
