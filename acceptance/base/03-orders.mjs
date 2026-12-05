// Base spec: order creation, all-or-nothing stock, sales windows, payments and cancellation.
// Includes concurrent buyers to check that nothing is oversold.
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq, isZ } from './lib.mjs';

const a = await mkUser('Owner A');
const b = await mkUser('Staff B');
const c = await mkUser('Buyer C');
const d = await mkUser('Buyer D');
const org = await mkOrg(a);
await req('POST', `/orgs/${org.id}/members`, { token: a.token, body: { email: b.email, role: 'staff' } });
const ev = await mkEvent(a, org.id);
const ga = await mkTT(a, org.id, ev.id, { name: 'GA', price_cents: 1500, quantity: 20, max_per_order: 4 });
const vip = await mkTT(a, org.id, ev.id, { name: 'VIP', price_cents: 5000, quantity: 2 });
const free = await mkTT(a, org.id, ev.id, { name: 'Free', price_cents: 0, quantity: 5 });
const draft = await mkEvent(a, org.id);
const draftTT = await mkTT(a, org.id, draft.id);
await publish(a, org.id, ev.id);
const other = await mkEvent(a, org.id);
const otherTT = await mkTT(a, org.id, other.id);
await publish(a, org.id, other.id);
const O = `/events/${ev.id}/orders`;
const post = (u, items, key, extra = {}) => req('POST', O, { token: u.token, body: { items, ...extra }, headers: key === null ? {} : { 'Idempotency-Key': key ?? uniq('k') } });

sec('Orders: create');
const t0 = Date.now();
const r1 = await post(c, [{ ticket_type_id: ga.id, quantity: 2 }, { ticket_type_id: vip.id, quantity: 1 }]);
const o1 = r1.json?.order || {};
check('create order 201 {order, tickets}', r1.status === 201 && o1.id && Array.isArray(r1.json.tickets), r1.text);
note('order keys', Object.keys(o1).join(','));
note('order.items[0]', JSON.stringify(o1.items?.[0]));
note('pending order tickets', JSON.stringify(r1.json?.tickets));
check('order pending, total 8000', o1.status === 'pending' && o1.total_cents === 8000, o1);
check('pending order has no tickets issued', r1.json?.tickets?.length === 0, r1.json?.tickets);
const exp = Date.parse(o1.expires_at);
check('expires_at Z and ~600s ahead', isZ(o1.expires_at) && Math.abs(exp - t0 - 600000) < 5000, [o1.expires_at, new Date(t0).toISOString()]);
check('order items carry ticket_type_id and quantity', Array.isArray(o1.items) && o1.items.length === 2 && o1.items.every((i) => i.ticket_type_id && Number.isInteger(i.quantity)), o1.items);
check('order references event and user', (o1.event_id === ev.id || o1.event?.id === ev.id) && (o1.user_id === c.id || o1.user?.id === c.id), o1);
check('order does not expose idempotency key or card', !/4242/.test(r1.text), r1.text);
for (const k of Object.keys(o1)) if (/_at$/.test(k) && o1[k] !== null) check(`order.${k} is Z timestamp`, isZ(o1[k]), o1[k]);
let pd = await req('GET', `/events/${ev.id}`);
const rem = (j, id) => j.ticket_types.find((t) => t.id === id).remaining;
check('pending order holds inventory (GA 18, VIP 1)', rem(pd.json, ga.id) === 18 && rem(pd.json, vip.id) === 1, pd.json.ticket_types.map((t) => t.remaining));

expectErr('order no auth 401', await req('POST', O, { body: { items: [{ ticket_type_id: ga.id, quantity: 1 }] }, headers: { 'Idempotency-Key': uniq('k') } }), 401, 'unauthenticated');
expectErr('order unknown event 404', await req('POST', `/events/nope/orders`, { token: c.token, body: { items: [{ ticket_type_id: ga.id, quantity: 1 }] }, headers: { 'Idempotency-Key': uniq('k') } }), 404, 'not_found');
expectErr('order draft event 404', await req('POST', `/events/${draft.id}/orders`, { token: c.token, body: { items: [{ ticket_type_id: draftTT.id, quantity: 1 }] }, headers: { 'Idempotency-Key': uniq('k') } }), 404, 'not_found');
expectErr('order draft event as org owner 404', await req('POST', `/events/${draft.id}/orders`, { token: a.token, body: { items: [{ ticket_type_id: draftTT.id, quantity: 1 }] }, headers: { 'Idempotency-Key': uniq('k') } }), 404, 'not_found');
expectErr('order draft event w/o key: 404 before 400', await req('POST', `/events/${draft.id}/orders`, { token: c.token, body: {} }), 404, 'not_found');
expectErr('tt of another event 400 validation_error', await post(c, [{ ticket_type_id: otherTT.id, quantity: 1 }]), 400, 'validation_error');
expectErr('unknown tt id 400 validation_error', await post(c, [{ ticket_type_id: 'nope', quantity: 1 }]), 400, 'validation_error');
note('unknown tt id status', (await post(c, [{ ticket_type_id: '00000000-0000-4000-8000-000000000000', quantity: 1 }])).status);
expectErr('max_per_order exceeded single line', await post(c, [{ ticket_type_id: ga.id, quantity: 5 }]), 400, 'max_per_order_exceeded');
expectErr('max_per_order exceeded by summed lines', await post(c, [{ ticket_type_id: ga.id, quantity: 2 }, { ticket_type_id: ga.id, quantity: 3 }]), 400, 'max_per_order_exceeded');
const sum = await post(d, [{ ticket_type_id: ga.id, quantity: 2 }, { ticket_type_id: ga.id, quantity: 2 }]);
check('split lines summing to max ok (4)', sum.status === 201 && sum.json.order.total_cents === 6000, sum.text);
note('merged items in response', JSON.stringify(sum.json?.order?.items));
await req('POST', `/orders/${sum.json.order.id}/cancel`, { token: d.token });
expectErr('sold_out all-or-nothing (VIP 2 when 1 left) 409', await post(d, [{ ticket_type_id: ga.id, quantity: 1 }, { ticket_type_id: vip.id, quantity: 2 }]), 409, 'sold_out');
pd = await req('GET', `/events/${ev.id}`);
check('failed order held nothing (GA 18, VIP 1)', rem(pd.json, ga.id) === 18 && rem(pd.json, vip.id) === 1, pd.json.ticket_types.map((t) => t.remaining));
expectErr('max exceeded and sold out: 400 before 409', await post(d, [{ ticket_type_id: ga.id, quantity: 5 }, { ticket_type_id: vip.id, quantity: 2 }]), 400, 'max_per_order_exceeded');
const badItems = [
  ['items missing', undefined], ['items empty', []], ['items not array', 'x'], ['items object', {}],
  ['quantity 0', [{ ticket_type_id: ga.id, quantity: 0 }]], ['quantity -1', [{ ticket_type_id: ga.id, quantity: -1 }]], ['quantity 1.5', [{ ticket_type_id: ga.id, quantity: 1.5 }]],
  ['quantity "2"', [{ ticket_type_id: ga.id, quantity: '2' }]], ['quantity missing', [{ ticket_type_id: ga.id }]], ['tt id missing', [{ quantity: 1 }]], ['tt id number', [{ ticket_type_id: 5, quantity: 1 }]], ['item null', [null]],
  ['quantity huge', [{ ticket_type_id: ga.id, quantity: 1e20 }]],
];
for (const [label, items] of badItems) {
  const r = await post(c, items);
  if (label === 'quantity huge') { check(`order invalid: ${label} 400`, r.status === 400, r.text); note('huge quantity code', r.json?.error?.code); }
  else expectErr(`order invalid: ${label} 400`, r, 400, 'validation_error');
}
const xf = await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], undefined, { holder_email: 'x@y.z', total_cents: 1 });
note('order with unexpected fields', `${xf.status} ${xf.json?.error?.code || ''}`);
if (xf.status === 201) await req('POST', `/orders/${xf.json.order.id}/cancel`, { token: c.token });

sec('Orders: sales window');
{
  const e2 = await mkEvent(a, org.id);
  const future = await mkTT(a, org.id, e2.id, { name: 'Future', sales_start: '2027-05-01T00:00:00Z' });
  const ended = await mkTT(a, org.id, e2.id, { name: 'Ended', sales_end: '2026-01-01T00:00:00Z' });
  const open = await mkTT(a, org.id, e2.id, { name: 'Open', sales_start: '2026-01-01T00:00:00Z', sales_end: '2027-06-01T00:00:00Z' });
  await publish(a, org.id, e2.id);
  const P = (items) => req('POST', `/events/${e2.id}/orders`, { token: c.token, body: { items }, headers: { 'Idempotency-Key': uniq('k') } });
  expectErr('before sales_start 409 sales_closed', await P([{ ticket_type_id: future.id, quantity: 1 }]), 409, 'sales_closed');
  expectErr('after sales_end 409 sales_closed', await P([{ ticket_type_id: ended.id, quantity: 1 }]), 409, 'sales_closed');
  expectErr('mixed open + closed line 409 sales_closed', await P([{ ticket_type_id: open.id, quantity: 1 }, { ticket_type_id: ended.id, quantity: 1 }]), 409, 'sales_closed');
  const ok = await P([{ ticket_type_id: open.id, quantity: 1 }]);
  check('inside window 201', ok.status === 201, ok.text);
  const pastEv = await mkEvent(a, org.id, { starts_at_local: '2026-12-01T10:00', ends_at_local: '2027-12-01T12:00' });
  const ptt = await mkTT(a, org.id, pastEv.id);
  await publish(a, org.id, pastEv.id);
  expectErr('event started 409 sales_closed', await req('POST', `/events/${pastEv.id}/orders`, { token: c.token, body: { items: [{ ticket_type_id: ptt.id, quantity: 1 }] }, headers: { 'Idempotency-Key': uniq('k') } }), 409, 'sales_closed');
  const st = await mkEvent(a, org.id, { starts_at_local: '2026-12-01T10:00', ends_at_local: '2027-12-01T12:00' });
  const stt = await mkTT(a, org.id, st.id, { quantity: 1, sales_end: '2028-01-01T00:00:00Z' });
  await publish(a, org.id, st.id);
  expectErr('event started closes sales even with later sales_end', await req('POST', `/events/${st.id}/orders`, { token: c.token, body: { items: [{ ticket_type_id: stt.id, quantity: 1 }] }, headers: { 'Idempotency-Key': uniq('k') } }), 409, 'sales_closed');
  const both = await req('POST', `/events/${st.id}/orders`, { token: c.token, body: { items: [{ ticket_type_id: stt.id, quantity: 5 }] }, headers: { 'Idempotency-Key': uniq('k') } });
  note('started event + qty over remaining (sold_out vs sales_closed)', both.json?.error?.code);
  const ce = await mkEvent(a, org.id); const ctt = await mkTT(a, org.id, ce.id); await publish(a, org.id, ce.id);
  await req('POST', `/orgs/${org.id}/events/${ce.id}/cancel`, { token: a.token });
  expectErr('order cancelled event 404', await req('POST', `/events/${ce.id}/orders`, { token: c.token, body: { items: [{ ticket_type_id: ctt.id, quantity: 1 }] }, headers: { 'Idempotency-Key': uniq('k') } }), 404, 'not_found');
}

sec('Orders: free');
const fr = await post(d, [{ ticket_type_id: free.id, quantity: 2 }]);
check('free order 201 created paid with 2 tickets', fr.status === 201 && fr.json.order.status === 'paid' && fr.json.order.total_cents === 0 && fr.json.tickets.length === 2, fr.text);
note('free order expires_at', JSON.stringify(fr.json?.order?.expires_at));
note('ticket keys', Object.keys(fr.json?.tickets?.[0] || {}).join(','));
expectErr('pay free (paid) order 409 invalid_order_state', await pay(d, fr.json.order.id), 409, 'invalid_order_state');
expectErr('cancel free (paid) order 409 invalid_order_state', await req('POST', `/orders/${fr.json.order.id}/cancel`, { token: d.token }), 409, 'invalid_order_state');
const mixed = await post(d, [{ ticket_type_id: free.id, quantity: 1 }, { ticket_type_id: ga.id, quantity: 1 }]);
check('mixed free+paid order is pending total 1500', mixed.status === 201 && mixed.json.order.status === 'pending' && mixed.json.order.total_cents === 1500, mixed.text);
await req('POST', `/orders/${mixed.json.order.id}/cancel`, { token: d.token });

sec('Orders: idempotency');
expectErr('missing Idempotency-Key 400', await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], null), 400, 'validation_error');
expectErr('empty Idempotency-Key 400', await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], ''), 400, 'validation_error');
expectErr('256-char key 400', await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], 'k'.repeat(256)), 400, 'validation_error');
expectErr('non-ASCII key 400', await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], 'café-' + uniq('k')), 400, 'validation_error');
const k255 = (uniq('k') + 'x'.repeat(255)).slice(0, 255);
const r255 = await post(d, [{ ticket_type_id: ga.id, quantity: 1 }], k255);
check('255-char key ok', r255.status === 201, r255.text.slice(0, 200));
const kSym = uniq('k') + ' !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
const rs = await post(d, [{ ticket_type_id: ga.id, quantity: 1 }], kSym);
check('printable ASCII symbols + inner space key ok', rs.status === 201, rs.text.slice(0, 200));
await req('POST', `/orders/${r255.json?.order?.id}/cancel`, { token: d.token });
await req('POST', `/orders/${rs.json?.order?.id}/cancel`, { token: d.token });

const key = uniq('idem');
const i1 = await post(d, [{ ticket_type_id: ga.id, quantity: 1 }, { ticket_type_id: ga.id, quantity: 2 }, { ticket_type_id: vip.id, quantity: 1 }], key);
check('idem first 201', i1.status === 201, i1.text);
const i2 = await post(d, [{ ticket_type_id: ga.id, quantity: 1 }, { ticket_type_id: ga.id, quantity: 2 }, { ticket_type_id: vip.id, quantity: 1 }], key);
check('idem replay: same status and body', i2.status === 201 && i2.text === i1.text, [i2.status, i2.text.slice(0, 200)]);
const i3 = await post(d, [{ ticket_type_id: vip.id, quantity: 1 }, { ticket_type_id: ga.id, quantity: 3 }], key);
check('idem replay with reordered + merged lines: same order', i3.status === 201 && i3.json?.order?.id === i1.json.order.id, [i3.status, i3.text.slice(0, 200)]);
const i4 = await post(d, [{ ticket_type_id: ga.id, quantity: 2 }, { ticket_type_id: vip.id, quantity: 1 }], key);
expectErr('idem same key different body 409', i4, 409, 'idempotency_conflict');
const i5 = await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], key);
check('idem key scoped per user: other user gets new order', i5.status === 201 && i5.json.order.id !== i1.json.order.id, i5.text.slice(0, 200));
pd = await req('GET', `/events/${ev.id}`);
check('idem replays created nothing new (GA 20-2-3-1=14, VIP 0)', rem(pd.json, ga.id) === 14 && rem(pd.json, vip.id) === 0, pd.json.ticket_types.map((t) => `${t.name}:${t.remaining}`));
const mo = await req('GET', '/me/orders?limit=100', { token: d.token });
check('idem: one order with that id in /me/orders', mo.json.items.filter((o) => o.id === i1.json.order.id).length === 1);
// replay after state change returns original response
await req('POST', `/orders/${i5.json.order.id}/cancel`, { token: c.token });
const i5b = await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], key);
check('idem replay after cancel: 201 same order id', i5b.status === 201 && i5b.json?.order?.id === i5.json.order.id, i5b.text.slice(0, 200));
note('idem replay after cancel shows status', i5b.json?.order?.status);
// failed request doesn't use up key
const fk = uniq('fail');
const f1 = await post(c, [{ ticket_type_id: vip.id, quantity: 1 }], fk);
expectErr('sold out with key', f1, 409, 'sold_out');
const f2 = await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], fk);
check('failed (409) request did not use up key: different body now 201', f2.status === 201, f2.text.slice(0, 200));
await req('POST', `/orders/${f2.json?.order?.id}/cancel`, { token: c.token });
const fk2 = uniq('fail');
expectErr('validation failure with key', await post(c, [{ ticket_type_id: ga.id, quantity: 0 }], fk2), 400, 'validation_error');
const f3 = await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], fk2);
check('failed (400) request did not use up key', f3.status === 201, f3.text.slice(0, 200));
await req('POST', `/orders/${f3.json?.order?.id}/cancel`, { token: c.token });
// same key on a different event
const kx = uniq('x');
const x1 = await post(c, [{ ticket_type_id: ga.id, quantity: 1 }], kx);
const x2 = await req('POST', `/events/${other.id}/orders`, { token: c.token, body: { items: [{ ticket_type_id: otherTT.id, quantity: 1 }] }, headers: { 'Idempotency-Key': kx } });
note('same key reused on a different event', `${x2.status} ${x2.json?.error?.code || ''}`);
await req('POST', `/orders/${x1.json?.order?.id}/cancel`, { token: c.token });
if (x2.status === 201) await req('POST', `/orders/${x2.json.order.id}/cancel`, { token: c.token });
// concurrent same key
const ck = uniq('conc');
const cs = await Promise.all(Array.from({ length: 8 }, () => post(c, [{ ticket_type_id: ga.id, quantity: 1 }], ck)));
const ids = new Set(cs.filter((r) => r.status === 201).map((r) => r.json.order.id));
note('concurrent same-key statuses', cs.map((r) => r.status).join(','));
check('concurrent same key: exactly one order id', ids.size === 1, [...ids]);
check('concurrent same key: all 201', cs.every((r) => r.status === 201), cs.map((r) => `${r.status}:${r.json?.error?.code || ''}`));
pd = await req('GET', `/events/${ev.id}`);
check('concurrent same key held only 1 (GA 13)', rem(pd.json, ga.id) === 13, rem(pd.json, ga.id));
await req('POST', `/orders/${[...ids][0]}/cancel`, { token: c.token });

sec('Payments');
const oid = o1.id;
expectErr('pay no auth 401', await req('POST', `/orders/${oid}/pay`, { body: { card_number: '4242424242424242' } }), 401, 'unauthenticated');
expectErr('pay by stranger 404', await pay(d, oid), 404, 'not_found');
expectErr('pay by org owner (not buyer) 403', await pay(a, oid), 403, 'forbidden');
expectErr('pay by org staff (not buyer) 403', await pay(b, oid), 403, 'forbidden');
expectErr('pay by owner with bad card: 403 before 400', await pay(a, oid, '1'), 403, 'forbidden');
expectErr('pay unknown order 404', await pay(c, 'nope'), 404, 'not_found');
expectErr('invalid card 400 invalid_card', await pay(c, oid, '1234567812345678'), 400, 'invalid_card');
expectErr('card with spaces 400 invalid_card', await pay(c, oid, '4242 4242 4242 4242'), 400, 'invalid_card');
expectErr('empty card 400', await pay(c, oid, ''), 400, 'invalid_card');
const mc = await req('POST', `/orders/${oid}/pay`, { token: c.token, body: {} });
check('missing card_number 400', mc.status === 400, mc.text);
note('missing card_number code', mc.json?.error?.code);
const nc = await req('POST', `/orders/${oid}/pay`, { token: c.token, body: { card_number: 4242424242424242 } });
note('numeric card_number 4242...', `${nc.status} ${nc.json?.error?.code || nc.json?.order?.status}`);
if (nc.status !== 200) {
  const dec = await pay(c, oid, '4000000000000002');
  expectErr('declined card 402 payment_declined', dec, 402, 'payment_declined');
  check('declined body leaks no card', !dec.text.includes('4000000000000002'));
  const gs = await req('GET', `/orders/${oid}`, { token: c.token });
  check('order still pending after decline', gs.json.order.status === 'pending', gs.json.order.status);
}
const [py1, py2, py3] = await Promise.all([pay(c, oid), pay(c, oid), pay(c, oid)]);
const pays = [py1, py2, py3];
note('3 concurrent pays', pays.map((p) => `${p.status}:${p.json?.error?.code || ''}`).join(' '));
const okp = pays.filter((p) => p.status === 200);
check('concurrent pay: exactly one 200', okp.length === 1, pays.map((p) => p.status));
check('concurrent pay: losers 409 invalid_order_state', pays.filter((p) => p.status !== 200).every((p) => p.status === 409 && p.json.error.code === 'invalid_order_state'), pays.map((p) => p.text.slice(0, 80)));
const paid = okp[0]?.json || {};
check('pay 200 {order, tickets} paid, 3 tickets', paid.order?.status === 'paid' && paid.tickets?.length === 3, JSON.stringify(paid).slice(0, 300));
note('paid order keys', Object.keys(paid.order || {}).join(','));
note('paid order card_last4', JSON.stringify(paid.order?.card_last4));
note('sample ticket', JSON.stringify(paid.tickets?.[0]));
const tk = paid.tickets || [];
check('tickets valid, holder_email = buyer email', tk.every((t) => t.status === 'valid' && t.holder_email === c.email.toLowerCase()), tk.map((t) => [t.status, t.holder_email]));
check('ticket codes unique and >=128 bits (>=22 url-safe chars / 32 hex)', new Set(tk.map((t) => t.code)).size === 3 && tk.every((t) => typeof t.code === 'string' && (/^[0-9a-f]+$/i.test(t.code) ? t.code.length >= 32 : t.code.length >= 22)), tk.map((t) => t.code));
check('tickets carry ticket_type_id and order_id', tk.every((t) => (t.ticket_type_id || t.ticket_type?.id) && (t.order_id === oid || t.order?.id === oid)), tk[0]);
check('ticket types of tickets match units (2 GA + 1 VIP)', tk.filter((t) => (t.ticket_type_id || t.ticket_type?.id) === ga.id).length === 2 && tk.filter((t) => (t.ticket_type_id || t.ticket_type?.id) === vip.id).length === 1);
check('no full card number in pay response', !okp[0]?.text.includes('4242424242424242'));
expectErr('pay again 409 invalid_order_state', await pay(c, oid), 409, 'invalid_order_state');
expectErr('pay paid order with invalid card: 400 before 409', await pay(c, oid, 'x'), 400, 'invalid_card');
expectErr('cancel paid order 409 invalid_order_state', await req('POST', `/orders/${oid}/cancel`, { token: c.token }), 409, 'invalid_order_state');
const led = await req('GET', `/orgs/${org.id}/ledger`, { token: a.token });
const pe = led.json.items.filter((e) => (e.order_id || e.order?.id) === oid);
check('one payment ledger entry for order total', pe.length === 1 && pe[0].type === 'payment' && pe[0].amount_cents === 8000, pe);
check('free order wrote no ledger entry', !led.json.items.some((e) => (e.order_id || e.order?.id) === fr.json.order.id));
check('ledger summary gross = 8000', led.json.summary?.gross_cents === 8000 && led.json.summary.refunded_cents === 0 && led.json.summary.net_cents === 8000, led.json.summary);
note('ledger entry keys', Object.keys(led.json.items[0] || {}).join(','));

sec('Orders: cancel');
const cz = await post(d, [{ ticket_type_id: ga.id, quantity: 2 }]);
pd = await req('GET', `/events/${ev.id}`); const before = rem(pd.json, ga.id);
expectErr('cancel by stranger 404', await req('POST', `/orders/${cz.json.order.id}/cancel`, { token: c.token }), 404, 'not_found');
expectErr('cancel by org owner 403', await req('POST', `/orders/${cz.json.order.id}/cancel`, { token: a.token }), 403, 'forbidden');
expectErr('cancel by org staff 403', await req('POST', `/orders/${cz.json.order.id}/cancel`, { token: b.token }), 403, 'forbidden');
expectErr('cancel no auth 401', await req('POST', `/orders/${cz.json.order.id}/cancel`), 401, 'unauthenticated');
const cc = await req('POST', `/orders/${cz.json.order.id}/cancel`, { token: d.token });
check('cancel 200 {order} cancelled', cc.status === 200 && cc.json.order.status === 'cancelled', cc.text);
pd = await req('GET', `/events/${ev.id}`);
check('cancel released inventory immediately', rem(pd.json, ga.id) === before + 2, [before, rem(pd.json, ga.id)]);
expectErr('cancel again 409', await req('POST', `/orders/${cz.json.order.id}/cancel`, { token: d.token }), 409, 'invalid_order_state');
expectErr('pay cancelled 409', await pay(d, cz.json.order.id), 409, 'invalid_order_state');
expectErr('cancel unknown order 404', await req('POST', `/orders/nope/cancel`, { token: d.token }), 404, 'not_found');

sec('Orders: read');
const go = await req('GET', `/orders/${oid}`, { token: c.token });
check('GET order buyer {order, tickets}', go.status === 200 && go.json.order.id === oid && go.json.tickets.length === 3, go.text.slice(0, 200));
check('GET order by owner 200', (await req('GET', `/orders/${oid}`, { token: a.token })).status === 200);
const gs = await req('GET', `/orders/${oid}`, { token: b.token });
check('GET order by staff 200', gs.status === 200);
note('staff sees ticket codes on order', gs.json?.tickets?.[0]?.code ? 'yes' : 'no');
expectErr('GET order stranger 404', await req('GET', `/orders/${oid}`, { token: d.token }), 404, 'not_found');
expectErr('GET order no auth 401', await req('GET', `/orders/${oid}`), 401, 'unauthenticated');
const outOwner = await mkUser(); await mkOrg(outOwner);
expectErr('GET order by owner of another org 404', await req('GET', `/orders/${oid}`, { token: outOwner.token }), 404, 'not_found');
const meo = await req('GET', '/me/orders', { token: c.token });
check('/me/orders paginated oldest first, only mine', meo.status === 200 && meo.json.items[0].id === oid && meo.json.items.every((o) => (o.user_id ?? c.id) === c.id) && 'next_cursor' in meo.json, meo.text.slice(0, 200));
const ts = meo.json.items.map((o) => Date.parse(o.created_at));
check('/me/orders ascending created_at', ts.every((t, i) => i === 0 || t >= ts[i - 1]), ts);
const meo2 = await req('GET', '/me/orders?limit=2', { token: c.token });
check('/me/orders limit+cursor', meo2.json.items.length === 2 && meo2.json.next_cursor);
note('/me/orders item keys', Object.keys(meo.json.items[0]).join(','));
const met = await req('GET', '/me/tickets', { token: c.token });
check('/me/tickets lists my 3 tickets', met.status === 200 && met.json.items.length === 3 && met.json.items.every((t) => t.holder_email === c.email.toLowerCase()), met.text.slice(0, 300));
note('/me/tickets item keys', Object.keys(met.json.items[0] || {}).join(','));
expectErr('/me/tickets no auth 401', await req('GET', '/me/tickets'), 401, 'unauthenticated');
expectErr('/me/orders no auth 401', await req('GET', '/me/orders'), 401, 'unauthenticated');
const oo = await req('GET', `/orgs/${org.id}/orders?limit=100`, { token: a.token });
check('org orders list (owner): paginated, includes all statuses', oo.status === 200 && oo.json.items.some((o) => o.id === oid) && oo.json.items.some((o) => o.status === 'cancelled') && 'next_cursor' in oo.json, oo.text.slice(0, 200));
const ot = oo.json.items.map((o) => Date.parse(o.created_at));
check('org orders oldest first', ot.every((t, i) => i === 0 || t >= ot[i - 1]));
check('org orders (staff) 200', (await req('GET', `/orgs/${org.id}/orders`, { token: b.token })).status === 200);
expectErr('org orders stranger 404', await req('GET', `/orgs/${org.id}/orders`, { token: d.token }), 404, 'not_found');
expectErr('org orders other-org owner 404', await req('GET', `/orgs/${org.id}/orders`, { token: outOwner.token }), 404, 'not_found');

sec('Orders: oversell (light)');
{
  const e3 = await mkEvent(a, org.id); const t3 = await mkTT(a, org.id, e3.id, { quantity: 5, price_cents: 100, max_per_order: 2 }); await publish(a, org.id, e3.id);
  const buyers = await Promise.all(Array.from({ length: 6 }, () => mkUser()));
  const rs = await Promise.all(buyers.flatMap((u) => [0, 1].map(() => req('POST', `/events/${e3.id}/orders`, { token: u.token, body: { items: [{ ticket_type_id: t3.id, quantity: 1 }] }, headers: { 'Idempotency-Key': uniq('k') } }))));
  const ok = rs.filter((r) => r.status === 201).length;
  check('12 concurrent single-unit orders on qty 5: exactly 5 succeed', ok === 5, rs.map((r) => r.status));
  check('losers get 409 sold_out', rs.filter((r) => r.status !== 201).every((r) => r.status === 409 && r.json.error.code === 'sold_out'), rs.map((r) => r.json?.error?.code));
  const g = await req('GET', `/events/${e3.id}`);
  check('remaining 0 after sellout', g.json.ticket_types[0].remaining === 0, g.json.ticket_types[0].remaining);
}
summary();
