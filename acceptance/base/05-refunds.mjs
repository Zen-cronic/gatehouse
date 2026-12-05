// Base spec: refunds, the ledger summary and its invariants, waitlist join and leave.
// Includes concurrent buying and refunding against the ledger totals.
import assert from 'node:assert';
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq, isZ } from './lib.mjs';

const a = await mkUser('Owner A');
const b = await mkUser('Staff B');
const c = await mkUser('Buyer C');
const d = await mkUser('Buyer D');
const org = await mkOrg(a);
await req('POST', `/orgs/${org.id}/members`, { token: a.token, body: { email: b.email, role: 'staff' } });
const x = await mkUser('Other owner'); const orgX = await mkOrg(x);
const ev = await mkEvent(a, org.id);
const ga = await mkTT(a, org.id, ev.id, { name: 'GA', price_cents: 1500, quantity: 10 });
const vip = await mkTT(a, org.id, ev.id, { name: 'VIP', price_cents: 5000, quantity: 4 });
await publish(a, org.id, ev.id);
const rem = async (id) => (await req('GET', `/events/${ev.id}`)).json.ticket_types.find((t) => t.id === id).remaining;
const ledger = async (q = '') => (await req('GET', `/orgs/${org.id}/ledger${q}`, { token: a.token })).json;
const refund = (u, orderId, ticket_ids, key, orgId = org.id) => req('POST', `/orgs/${orgId}/orders/${orderId}/refunds`, { token: u.token, body: { ticket_ids }, headers: key === null ? {} : { 'Idempotency-Key': key ?? uniq('rk') } });

const o = await mkOrder(c, ev.id, [{ ticket_type_id: ga.id, quantity: 2 }, { ticket_type_id: vip.id, quantity: 2 }]);
const pending = await mkOrder(d, ev.id, [{ ticket_type_id: ga.id, quantity: 1 }]);
const p = await pay(c, o.json.order.id);
const oid = o.json.order.id;
const tks = p.json.tickets;
const gaT = tks.filter((t) => t.ticket_type_id === ga.id); const vipT = tks.filter((t) => t.ticket_type_id === vip.id);
const o2 = await mkOrder(d, ev.id, [{ ticket_type_id: ga.id, quantity: 1 }]);
const p2 = await pay(d, o2.json.order.id);

sec('Refunds');
expectErr('refund no auth 401', await req('POST', `/orgs/${org.id}/orders/${oid}/refunds`, { body: { ticket_ids: [gaT[0].id] }, headers: { 'Idempotency-Key': uniq('k') } }), 401, 'unauthenticated');
expectErr('refund staff 403', await refund(b, oid, [gaT[0].id]), 403, 'forbidden');
expectErr('refund staff invalid body: 403 before 400', await refund(b, oid, 'x'), 403, 'forbidden');
expectErr('refund buyer (non-member) 404', await refund(c, oid, [gaT[0].id]), 404, 'not_found');
expectErr('refund via other org path 404', await refund(x, oid, [gaT[0].id], undefined, orgX.id), 404, 'not_found');
expectErr('refund unknown order 404', await refund(a, 'nope', [gaT[0].id]), 404, 'not_found');
expectErr('refund missing key 400', await refund(a, oid, [gaT[0].id], null), 400, 'validation_error');
expectErr('refund empty ticket_ids 400', await refund(a, oid, []), 400, 'validation_error');
expectErr('refund ticket_ids missing 400', await req('POST', `/orgs/${org.id}/orders/${oid}/refunds`, { token: a.token, body: {}, headers: { 'Idempotency-Key': uniq('k') } }), 400, 'validation_error');
expectErr('refund ticket_ids not array 400', await refund(a, oid, 'abc'), 400, 'validation_error');
expectErr('refund ticket from another order 400', await refund(a, oid, [gaT[0].id, p2.json.tickets[0].id]), 400, 'validation_error');
const unk = await refund(a, oid, ['nope-ticket']);
check('refund unknown ticket id 400', unk.status === 400, unk.text);
expectErr('refund pending order 409 invalid_order_state', await refund(a, pending.json.order.id, [gaT[0].id]), 409, 'invalid_order_state');
const dupIds = await refund(a, oid, [gaT[0].id, gaT[0].id], uniq('dupprobe'));
note('duplicate ticket ids in one refund', `${dupIds.status} ${dupIds.json?.error?.code || JSON.stringify(dupIds.json?.refund)}`);
const dupUsed = dupIds.status === 201;
const before = await rem(ga.id);
const rk = uniq('rk');
const target = dupUsed ? gaT[1] : gaT[0];
const r1 = await refund(a, oid, [target.id, vipT[0].id], rk);
check('refund 201 {refund, order}', r1.status === 201 && r1.json.refund && r1.json.order?.id === oid, r1.text);
note('refund keys', Object.keys(r1.json?.refund || {}).join(','));
note('refund object', JSON.stringify(r1.json?.refund));
check('refund amount = sum of ticket prices (6500)', r1.json?.refund?.amount_cents === 6500, r1.json?.refund);
check('order partially_refunded', r1.json?.order?.status === 'partially_refunded', r1.json?.order?.status);
const g = await req('GET', `/orders/${oid}`, { token: c.token });
check('refunded tickets void, others valid', g.json.tickets.filter((t) => t.status === 'void').length === (dupUsed ? 3 : 2) && g.json.tickets.find((t) => t.id === vipT[1].id).status === 'valid', g.json.tickets.map((t) => t.status));
check('refund released inventory', (await rem(ga.id)) === before + 1 && (await rem(vip.id)) === 3, [before, await rem(ga.id), await rem(vip.id)]);
const r1b = await refund(a, oid, [vipT[0].id, target.id], rk);
let same = true; try { assert.deepStrictEqual(r1b.json, r1.json); } catch { same = false; }
check('refund replay (ids reordered): 201 and same response', r1b.status === 201 && same, [r1b.status, r1b.text.slice(0, 300)]);
expectErr('refund same key different body 409', await refund(a, oid, [vipT[1].id], rk), 409, 'idempotency_conflict');
let L = await ledger();
const refs = L.items.filter((e) => e.type === 'refund' && e.order_id === oid);
check('one refund ledger entry (no double refund)', refs.length === (dupUsed ? 2 : 1) && refs.at(-1).amount_cents === 6500, refs);
check('ledger amounts positive ints', L.items.every((e) => Number.isInteger(e.amount_cents) && e.amount_cents >= 0), L.items.map((e) => e.amount_cents));
expectErr('refund already void ticket 409 already_refunded', await refund(a, oid, [target.id]), 409, 'already_refunded');
expectErr('refund void + valid ticket: nothing refunded, 409', await refund(a, oid, [vipT[1].id, target.id]), 409, 'already_refunded');
check('atomic: valid ticket untouched after failed refund', (await req('GET', `/orders/${oid}`, { token: c.token })).json.tickets.find((t) => t.id === vipT[1].id).status === 'valid');
// checked-in ticket
const ci = await req('POST', `/orgs/${org.id}/events/${ev.id}/check-in`, { token: b.token, body: { code: vipT[1].code } });
check('check-in ok for refund test', ci.status === 200, ci.text);
expectErr('refund checked-in ticket 409 ticket_checked_in', await refund(a, oid, [vipT[1].id]), 409, 'ticket_checked_in');
const mixedBad = await refund(a, oid, [vipT[1].id, p2.json.tickets[0].id]);
expectErr('checked-in + foreign ticket: 400 before 409', mixedBad, 400, 'validation_error');
if (!dupUsed) {
  const r2 = await refund(a, oid, [gaT[1].id]);
  check('second refund 201, still partially_refunded (one checked-in remains)', r2.status === 201 && r2.json.order.status === 'partially_refunded' && r2.json.refund.amount_cents === 1500, r2.text);
}
// full refund -> refunded
const r3 = await refund(a, o2.json.order.id, [p2.json.tickets[0].id]);
check('full refund -> order refunded', r3.status === 201 && r3.json.order.status === 'refunded', r3.text);
const again = await refund(a, o2.json.order.id, [p2.json.tickets[0].id]);
check('refund on refunded order 409', again.status === 409, again.text);
note('refund on fully refunded order code (invalid_order_state vs already_refunded)', again.json?.error?.code);
expectErr('pay refunded order 409', await pay(d, o2.json.order.id), 409, 'invalid_order_state');
// key scope: same key different order
const sk = uniq('same');
const e2 = await mkEvent(a, org.id); const t2 = await mkTT(a, org.id, e2.id, { price_cents: 700, quantity: 5 }); const tf = await mkTT(a, org.id, e2.id, { name: 'Free', price_cents: 0, quantity: 5 }); await publish(a, org.id, e2.id);
const oa = await mkOrder(c, e2.id, [{ ticket_type_id: t2.id, quantity: 2 }]); const pa = await pay(c, oa.json.order.id);
const of = await mkOrder(c, e2.id, [{ ticket_type_id: tf.id, quantity: 1 }]);
const [c1, c2, c3] = await Promise.all([0, 1, 2].map(() => refund(a, oa.json.order.id, [pa.json.tickets[0].id], sk)));
note('3 concurrent same-key refunds', [c1, c2, c3].map((r) => `${r.status}:${r.json?.error?.code || ''}`).join(' '));
const [c4, c5] = await Promise.all([0, 1].map(() => refund(a, oa.json.order.id, [pa.json.tickets[1].id])));
note('2 concurrent different-key refunds of same ticket', [c4, c5].map((r) => `${r.status}:${r.json?.error?.code || ''}`).join(' '));
check('concurrent different-key refunds: exactly one 201', [c4, c5].filter((r) => r.status === 201).length === 1);
L = await ledger('?limit=100');
check('concurrent refunds: exactly 2 refund entries for order', L.items.filter((e) => e.type === 'refund' && e.order_id === oa.json.order.id).length === 2, L.items.filter((e) => e.order_id === oa.json.order.id));
const rf = await refund(a, of.json.order.id, [of.json.tickets[0].id]);
note('refund of free-order ticket', `${rf.status} ${rf.json?.error?.code || 'amount=' + rf.json?.refund?.amount_cents + ' order=' + rf.json?.order?.status}`);
L = await ledger('?limit=100');
note('ledger entry for free refund (amount 0)?', L.items.some((e) => e.order_id === of.json.order.id) ? 'yes' : 'no');

sec('Ledger');
expectErr('ledger staff 403', await req('GET', `/orgs/${org.id}/ledger`, { token: b.token }), 403, 'forbidden');
expectErr('ledger outsider 404', await req('GET', `/orgs/${org.id}/ledger`, { token: c.token }), 404, 'not_found');
expectErr('ledger no auth 401', await req('GET', `/orgs/${org.id}/ledger`), 401, 'unauthenticated');
expectErr('ledger staff bad limit: 403 before 400', await req('GET', `/orgs/${org.id}/ledger?limit=0`, { token: b.token }), 403, 'forbidden');
check('ledger shape {items,next_cursor,summary}', Array.isArray(L.items) && 'next_cursor' in L && L.summary, Object.keys(L));
const gross = L.items.filter((e) => e.type === 'payment').reduce((s, e) => s + e.amount_cents, 0);
const refd = L.items.filter((e) => e.type === 'refund').reduce((s, e) => s + e.amount_cents, 0);
check('summary = sums of entries; net = gross - refunded', L.summary.gross_cents === gross && L.summary.refunded_cents === refd && L.summary.net_cents === gross - refd, [L.summary, gross, refd]);
check('gross expected 13000+1500+1400', gross === 13000 + 1500 + 1400, gross);
check('ledger entries: type, amount_cents, order, created_at Z', L.items.every((e) => ['payment', 'refund'].includes(e.type) && isZ(e.created_at) && e.order_id), L.items[0]);
const lt = L.items.map((e) => Date.parse(e.created_at));
check('ledger oldest first', lt.every((t, i) => i === 0 || t >= lt[i - 1]) && L.items[0].type === 'payment');
const pg = await ledger('?limit=2');
check('ledger page: 2 items, cursor, summary covers whole org', pg.items.length === 2 && pg.next_cursor && pg.summary.gross_cents === gross && pg.summary.refunded_cents === refd, pg.summary);
const pg2 = await ledger(`?limit=2&cursor=${encodeURIComponent(pg.next_cursor)}`);
check('ledger page 2 continues without overlap', pg2.items.length === 2 && pg2.items[0].id === L.items[2].id && pg2.summary.gross_cents === gross, pg2.items.map((e) => e.id));
expectErr('ledger bad cursor 400', await req('GET', `/orgs/${org.id}/ledger?cursor=zzz`, { token: a.token }), 400, 'validation_error');
const emptyL = (await req('GET', `/orgs/${orgX.id}/ledger`, { token: x.token })).json;
check('empty ledger summary zeros', emptyL.items.length === 0 && emptyL.summary.gross_cents === 0 && emptyL.summary.refunded_cents === 0 && emptyL.summary.net_cents === 0 && emptyL.next_cursor === null, emptyL);
for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) { const r = await req(m, `/orgs/${org.id}/ledger`, { token: a.token, body: {} }); check(`ledger ${m} not allowed (404/405)`, [404, 405].includes(r.status), r.status); }

sec('Waitlist');
{
  const e = await mkEvent(a, org.id);
  const t = await mkTT(a, org.id, e.id, { name: 'Hot', price_cents: 1000, quantity: 3, max_per_order: 3 });
  const tOpen = await mkTT(a, org.id, e.id, { name: 'Open', price_cents: 1000, quantity: 3 });
  const dr = await mkEvent(a, org.id); const drT = await mkTT(a, org.id, dr.id);
  await publish(a, org.id, e.id);
  const W = `/events/${e.id}/ticket-types/${t.id}/waitlist`;
  const [w1, w2, w3, w4] = await Promise.all([0, 1, 2, 3].map((i) => mkUser('W' + i)));
  expectErr('join when not sold out 409 not_sold_out', await req('POST', W, { token: w1.token }), 409, 'not_sold_out');
  const hold = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 2 }]);
  const hold2 = await mkOrder(d, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
  expectErr('join no auth 401', await req('POST', W), 401, 'unauthenticated');
  expectErr('join unknown event 404', await req('POST', `/events/nope/ticket-types/${t.id}/waitlist`, { token: w1.token }), 404, 'not_found');
  expectErr('join unknown tt 404', await req('POST', `/events/${e.id}/ticket-types/nope/waitlist`, { token: w1.token }), 404, 'not_found');
  expectErr('join tt of other event 404', await req('POST', `/events/${e.id}/ticket-types/${ga.id}/waitlist`, { token: w1.token }), 404, 'not_found');
  expectErr('join draft event 404', await req('POST', `/events/${dr.id}/ticket-types/${drT.id}/waitlist`, { token: w1.token }), 404, 'not_found');
  expectErr('waitlist/me when not on list 404', await req('GET', `${W}/me`, { token: w1.token }), 404, 'not_found');
  expectErr('leave when not on list 404', await req('DELETE', W, { token: w1.token }), 404, 'not_found');
  const j1 = await req('POST', W, { token: w1.token });
  check('join 201 {position:1} (sold out by held orders)', j1.status === 201 && j1.json.position === 1, j1.text);
  expectErr('join twice 409 already_on_waitlist', await req('POST', W, { token: w1.token }), 409, 'already_on_waitlist');
  const j2 = await req('POST', W, { token: w2.token }); const j3 = await req('POST', W, { token: w3.token }); const j4 = await req('POST', W, { token: w4.token });
  check('positions 2,3,4 FCFS', j2.json.position === 2 && j3.json.position === 3 && j4.json.position === 4, [j2.text, j3.text, j4.text]);
  const m3 = await req('GET', `${W}/me`, { token: w3.token });
  check('GET waitlist/me 200 {position:3}', m3.status === 200 && m3.json.position === 3, m3.text);
  const lv = await req('DELETE', W, { token: w2.token });
  check('leave 204', lv.status === 204 && lv.text === '', [lv.status, lv.text]);
  check('after leave, those behind move up (w3 -> 2, w4 -> 3)', (await req('GET', `${W}/me`, { token: w3.token })).json.position === 2 && (await req('GET', `${W}/me`, { token: w4.token })).json.position === 3);
  expectErr('left user /me 404', await req('GET', `${W}/me`, { token: w2.token }), 404, 'not_found');
  const rj = await req('POST', W, { token: w2.token });
  check('rejoin goes to the back (position 4)', rj.status === 201 && rj.json.position === 4, rj.text);
  // order with waitlist non-empty and nothing left
  expectErr('buy while sold out 409 sold_out', await mkOrder(w4, e.id, [{ ticket_type_id: t.id, quantity: 1 }]), 409, 'sold_out');
  // owner of held order joining waitlist
  const cj = await req('POST', W, { token: c.token });
  note('user holding a pending order joins waitlist', `${cj.status} ${cj.text}`);
  if (cj.status === 201) await req('DELETE', W, { token: c.token });
  // cancel 2-unit order -> promotes w1 and w3
  const cz = await req('POST', `/orders/${hold.json.order.id}/cancel`, { token: c.token });
  check('cancel holder order 200', cz.status === 200);
  await new Promise((r) => setTimeout(r, 1500));
  const w1o = (await req('GET', '/me/orders', { token: w1.token })).json.items;
  const w3o = (await req('GET', '/me/orders', { token: w3.token })).json.items;
  check('w1 promoted: pending order for 1 ticket', w1o.length === 1 && w1o[0].status === 'pending' && w1o[0].total_cents === 1000 && w1o[0].items.length === 1 && w1o[0].items[0].quantity === 1 && w1o[0].items[0].ticket_type_id === t.id, w1o);
  check('promoted order has expires_at ~600s ahead', w1o[0] && isZ(w1o[0].expires_at) && Math.abs(Date.parse(w1o[0].expires_at) - Date.now() - 600000) < 10000, w1o[0]?.expires_at);
  check('each released unit promotes one person (w3 promoted too)', w3o.length === 1 && w3o[0].status === 'pending', w3o);
  expectErr('promoted user removed from waitlist', await req('GET', `${W}/me`, { token: w1.token }), 404, 'not_found');
  check('w4 moved up to position 1, w2 to 2', (await req('GET', `${W}/me`, { token: w4.token })).json.position === 1 && (await req('GET', `${W}/me`, { token: w2.token })).json.position === 2);
  const g = await req('GET', `/events/${e.id}`);
  check('released units not on public sale while waitlist non-empty (remaining 0)', g.json.ticket_types.find((z) => z.id === t.id).remaining === 0, g.json.ticket_types);
  expectErr('public buy still sold_out', await mkOrder(d, e.id, [{ ticket_type_id: t.id, quantity: 1 }]), 409, 'sold_out');
  // promoted user can pay
  const pw = await pay(w1, w1o[0].id);
  check('promoted user pays 200 and gets 1 ticket', pw.status === 200 && pw.json.tickets.length === 1, pw.text.slice(0, 200));
  // promoted order cancelled -> next promoted
  await req('POST', `/orders/${w3o[0].id}/cancel`, { token: w3.token });
  await new Promise((r) => setTimeout(r, 1500));
  const w4o = (await req('GET', '/me/orders', { token: w4.token })).json.items;
  check('promoted order cancelled -> next in line (w4) promoted', w4o.length === 1 && w4o[0].status === 'pending', w4o);
  check('w2 now position 1', (await req('GET', `${W}/me`, { token: w2.token })).json.position === 1);
  // refund releases -> promotes w2
  const rr = await refund(a, w1o[0].id, [pw.json.tickets[0].id]);
  check('refund on waitlisted type 201', rr.status === 201, rr.text.slice(0, 200));
  await new Promise((r) => setTimeout(r, 1500));
  const w2o = (await req('GET', '/me/orders', { token: w2.token })).json.items;
  check('refund release promotes next (w2)', w2o.length === 1 && w2o[0].status === 'pending', w2o);
  // waitlist now empty; release goes back to public
  await req('POST', `/orders/${w2o[0].id}/cancel`, { token: w2.token });
  await new Promise((r) => setTimeout(r, 800));
  const g2 = await req('GET', `/events/${e.id}`);
  check('waitlist empty: released unit back on public sale (remaining 1)', g2.json.ticket_types.find((z) => z.id === t.id).remaining === 1, g2.json.ticket_types.map((z) => z.remaining));
  expectErr('join when remaining>0 again 409 not_sold_out', await req('POST', W, { token: w2.token }), 409, 'not_sold_out');
  // started event
  const pe = await mkEvent(a, org.id, { starts_at_local: '2026-12-01T10:00', ends_at_local: '2027-12-01T12:00' });
  const pt = await mkTT(a, org.id, pe.id, { quantity: 1 }); await publish(a, org.id, pe.id);
  expectErr('join started event 409 sales_closed', await req('POST', `/events/${pe.id}/ticket-types/${pt.id}/waitlist`, { token: w1.token }), 409, 'sales_closed');

  // free ticket type promotion -> paid order
  const fe = await mkEvent(a, org.id); const ft = await mkTT(a, org.id, fe.id, { name: 'Free', price_cents: 0, quantity: 1 }); await publish(a, org.id, fe.id);
  const fo = await mkOrder(c, fe.id, [{ ticket_type_id: ft.id, quantity: 1 }]);
  const FW = `/events/${fe.id}/ticket-types/${ft.id}/waitlist`;
  const fj = await req('POST', FW, { token: w1.token });
  check('join sold-out free type 201', fj.status === 201 && fj.json.position === 1, fj.text);
  const fr = await refund(a, fo.json.order.id, [fo.json.tickets[0].id]);
  note('refund free ticket to release', `${fr.status} ${fr.json?.error?.code || ''}`);
  await new Promise((r) => setTimeout(r, 1500));
  const fw = (await req('GET', '/me/orders', { token: w1.token })).json.items.filter((z) => z.event_id === fe.id);
  check('free type promotion creates paid order', fw.length === 1 && fw[0].status === 'paid' && fw[0].total_cents === 0, fw);
  if (fw[0]) { const fg = await req('GET', `/orders/${fw[0].id}`, { token: w1.token }); check('free promoted order has 1 ticket issued', fg.json.tickets.length === 1 && fg.json.tickets[0].status === 'valid', fg.json.tickets); }

  // raising quantity with waitlist non-empty
  const qe = await mkEvent(a, org.id); const qt = await mkTT(a, org.id, qe.id, { quantity: 1 }); await publish(a, org.id, qe.id);
  await mkOrder(c, qe.id, [{ ticket_type_id: qt.id, quantity: 1 }]);
  await req('POST', `/events/${qe.id}/ticket-types/${qt.id}/waitlist`, { token: w1.token });
  await req('PATCH', `/orgs/${org.id}/events/${qe.id}/ticket-types/${qt.id}`, { token: a.token, body: { quantity: 2 } });
  await new Promise((r) => setTimeout(r, 1000));
  const qg = await req('GET', `/events/${qe.id}`);
  const qm = await req('GET', `/events/${qe.id}/ticket-types/${qt.id}/waitlist/me`, { token: w1.token });
  note('raise quantity with waiter: remaining / waiter still on list?', `${qg.json.ticket_types[0].remaining} / ${qm.status} ${qm.text}`);
}
summary();
