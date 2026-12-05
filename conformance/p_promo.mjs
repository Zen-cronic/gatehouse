import { api, reg, mkOrg, mkEvent, mkTT, publish, order, pay, addMember, key, uniq, check, expect, summary, sleep } from './lib.mjs';
const owner = await reg('Owner Promo'); const org = await mkOrg(owner.token); const E = `/api/orgs/${org.id}/events`;
const staff = await reg('Staff Promo'); await addMember(owner.token, org.id, staff.email, 'staff'); const out = await reg('Out Sider');
const ev = await mkEvent(owner.token, org.id, { tax_rate_bps: 1300 });
const a = await mkTT(owner.token, org.id, ev.id, { name: 'Floor', price_cents: 999, fee_cents: 150, quantity: 50 });
const z = await mkTT(owner.token, org.id, ev.id, { name: 'Balcony', price_cents: 400, quantity: 50 });
const ev2 = await mkEvent(owner.token, org.id); const other = await mkTT(owner.token, org.id, ev2.id);
await publish(owner.token, org.id, ev.id);
const PC = `${E}/${ev.id}/promo-codes`; const mk = (body, tok = owner.token) => api('POST', PC, { token: tok, body });
// create: fields and rules
const c1 = await mk({ code: 'early-10', discount_type: 'percent', discount_value: 10 }, staff.token); expect('staff creates', c1, 201); const p1 = c1.body.promo_code;
check('code upper case; defaults active true, max null, redemptions 0, id, created_at', p1.code === 'EARLY-10' && p1.active === true && p1.max_redemptions === null && p1.redemptions === 0 && p1.id && /Z$/.test(p1.created_at) && p1.discount_type === 'percent' && p1.discount_value === 10, JSON.stringify(p1));
expect('same code other case -> 409 promo_code_taken', await mk({ code: 'EARLY-10', discount_type: 'amount', discount_value: 5 }), 409, 'promo_code_taken');
expect('same code on another event ok', await api('POST', `${E}/${ev2.id}/promo-codes`, { token: owner.token, body: { code: 'early-10', discount_type: 'amount', discount_value: 5 } }), 201);
for (const [n, b] of [['3 chars', { code: 'abc' }], ['33 chars', { code: 'a'.repeat(33) }], ['underscore', { code: 'ab_cd' }], ['space', { code: 'ab cd' }], ['missing code', { code: undefined }], ['bad type', { discount_type: 'half' }], ['missing type', { discount_type: undefined }], ['percent 0', { discount_value: 0 }], ['percent 101', { discount_value: 101 }], ['percent 1.5', { discount_value: 1.5 }], ['missing value', { discount_value: undefined }], ['amount 0', { discount_type: 'amount', discount_value: 0 }], ['max 0', { max_redemptions: 0 }], ['max 1.5', { max_redemptions: 1.5 }], ['tt of another event', { ticket_type_ids: [other.id] }], ['tt unknown', { ticket_type_ids: [crypto.randomUUID()] }], ['ends before starts', { starts_at: '2027-01-02T00:00:00Z', ends_at: '2027-01-01T00:00:00Z' }], ['ends = starts', { starts_at: '2027-01-02T00:00:00Z', ends_at: '2027-01-02T00:00:00Z' }], ['active not bool', { active: 'yes' }], ['unknown field', { nope: 1 }]]) expect(`create ${n} -> 400`, await mk({ code: uniq('c').slice(0, 20), discount_type: 'percent', discount_value: 10, ...b }), 400, 'validation_error');
expect('4 chars ok', await mk({ code: 'ab-1', discount_type: 'percent', discount_value: 100 }), 201); expect('32 chars ok', await mk({ code: 'B'.repeat(32), discount_type: 'amount', discount_value: 1 }), 201);
expect('outsider create -> 404', await mk({ code: 'outs', discount_type: 'percent', discount_value: 1 }, out.token), 404, 'not_found'); expect('no token -> 401', await api('POST', PC, { body: {} }), 401, 'unauthenticated'); expect('outsider w/ bad body -> 404', await mk({}, out.token), 404, 'not_found');
const amt = (await mk({ code: 'five-off', discount_type: 'amount', discount_value: 500, ticket_type_ids: [a.id], max_redemptions: 2 })).body.promo_code; check('amount code on Floor only, max 2', amt.ticket_type_ids?.length === 1 && amt.max_redemptions === 2, JSON.stringify(amt));
const big = (await mk({ code: 'big-off', discount_type: 'amount', discount_value: 5000 })).body.promo_code;
const win = (await mk({ code: 'later', discount_type: 'percent', discount_value: 50, starts_at: new Date(Date.now() + 3600e3).toISOString() })).body.promo_code; const gone = (await mk({ code: 'gone', discount_type: 'percent', discount_value: 50, starts_at: '2026-01-01T00:00:00Z', ends_at: '2026-06-01T00:00:00Z' })).body.promo_code;
const off = (await mk({ code: 'offf', discount_type: 'percent', discount_value: 50, active: false })).body.promo_code; check('inactive created', off.active === false);
const balc = (await mk({ code: 'balc', discount_type: 'percent', discount_value: 50, ticket_type_ids: [z.id] })).body.promo_code;
const ls = await api('GET', `${PC}?limit=3`, { token: staff.token }); check('list paginated, oldest first', ls.status === 200 && ls.body.items.length === 3 && ls.body.items[0].id === p1.id && ls.body.next_cursor); expect('outsider list -> 404', await api('GET', PC, { token: out.token }), 404, 'not_found');
// using a code
const O = (u, items, extra, k = key()) => order(u.token, ev.id, items, k, extra); const b = await reg('Buyer Pat'); const b2 = await reg('Buyer Quin'); const b3 = await reg('Buyer Rui');
const o1 = await O(b, [{ ticket_type_id: a.id, quantity: 2 }, { ticket_type_id: z.id, quantity: 1 }], { promo_code: 'early-10' }); expect('order with percent code (lower case)', o1, 201); const oo = o1.body.order;
// Floor: disc floor(999*10/100)=99 -> paid 900, fee 150, tax round(1050*.13=136.5)=137 ; Balcony: disc 40 -> 360, tax round(46.8)=47
check('percent: subtotal 2398, discount 238, fees 300, tax 321, total 2781', oo.subtotal_cents === 2398 && oo.discount_cents === 238 && oo.fees_cents === 300 && oo.tax_cents === 321 && oo.total_cents === 2781, JSON.stringify({ s: oo.subtotal_cents, d: oo.discount_cents, f: oo.fees_cents, t: oo.tax_cents, tot: oo.total_cents }));
const rd = async (id) => (await api('GET', PC + '?limit=100', { token: owner.token })).body.items.find((x) => x.id === id);
check('redemption counts from creation (1)', (await rd(p1.id)).redemptions === 1);
expect('second order same user same code (pending first) -> 409 promo_code_already_used', await O(b, [{ ticket_type_id: z.id, quantity: 1 }], { promo_code: 'EARLY-10' }), 409, 'promo_code_already_used');
const pd = await pay(b.token, oo.id); expect('pay', pd, 200); const tf = pd.body.tickets.find((t) => t.ticket_type_id === a.id); const tb = pd.body.tickets.find((t) => t.ticket_type_id === z.id);
check('tickets: Floor paid 900 fee 150 tax 137; Balcony paid 360 fee 0 tax 47; price_cents stays 999', tf.price_paid_cents === 900 && tf.fee_cents === 150 && tf.tax_cents === 137 && tb.price_paid_cents === 360 && tb.tax_cents === 47 && tf.price_cents === 999, JSON.stringify([tf.price_paid_cents, tf.fee_cents, tf.tax_cents, tb.price_paid_cents, tb.tax_cents, tf.price_cents]));
expect('after paid: same user again -> 409 promo_code_already_used', await O(b, [{ ticket_type_id: z.id, quantity: 1 }], { promo_code: 'early-10' }), 409, 'promo_code_already_used');
// the four invalid cases: same status, code, message
const inv = []; for (const [n, code, items] of [['unknown', 'NOSUCH-1', [{ ticket_type_id: a.id, quantity: 1 }]], ['inactive', 'offf', [{ ticket_type_id: a.id, quantity: 1 }]], ['before window', 'later', [{ ticket_type_id: a.id, quantity: 1 }]], ['after window', 'gone', [{ ticket_type_id: a.id, quantity: 1 }]], ['no eligible ticket type', 'balc', [{ ticket_type_id: a.id, quantity: 1 }]], ['code of another event', 'B'.repeat(31) + 'X', [{ ticket_type_id: a.id, quantity: 1 }]]]) { const r = await O(b2, items, { promo_code: code }); expect(`invalid: ${n} -> 400 invalid_promo_code`, r, 400, 'invalid_promo_code'); inv.push(r.body?.error?.message); }
check('all invalid cases share one message', new Set(inv).size === 1, JSON.stringify([...new Set(inv)]));
expect('promo_code not a string -> 400', await O(b2, [{ ticket_type_id: a.id, quantity: 1 }], { promo_code: 5 }), 400);
expect('invalid code AND sold out qty -> 400 first', await O(b2, [{ ticket_type_id: a.id, quantity: 9 }, { ticket_type_id: z.id, quantity: 10 }], { promo_code: 'nosuch-1' }), 400, 'invalid_promo_code');
// amount code: only eligible type discounted; min(discount, price); fees never discounted
const o2 = await O(b2, [{ ticket_type_id: a.id, quantity: 1 }, { ticket_type_id: z.id, quantity: 1 }], { promo_code: 'FIVE-OFF' }); check('amount on Floor only: discount 500, subtotal 1399, fees 150, tax round(649*.13=84.37)=84 + 52 = 136, total 1185', o2.body?.order?.discount_cents === 500 && o2.body.order.subtotal_cents === 1399 && o2.body.order.fees_cents === 150 && o2.body.order.tax_cents === 136 && o2.body.order.total_cents === 1185, JSON.stringify(o2.body?.order));
const o3 = await O(b3, [{ ticket_type_id: a.id, quantity: 2 }], { promo_code: 'big-off' }); check('amount above price: min(5000, 999) per ticket; fee and its tax still charged; not free', o3.body?.order?.discount_cents === 1998 && o3.body.order.total_cents === 2 * (150 + 20) && o3.body.order.status === 'pending', JSON.stringify(o3.body?.order));
// max_redemptions and release on cancel
const o4 = await O(b3, [{ ticket_type_id: a.id, quantity: 1 }], { promo_code: 'five-off' }); expect('second redemption of FIVE-OFF', o4, 201);
const b4 = await reg('Buyer Sol'); expect('third -> 409 promo_code_exhausted', await O(b4, [{ ticket_type_id: a.id, quantity: 1 }], { promo_code: 'five-off' }), 409, 'promo_code_exhausted');
expect('exhausted AND already used (b2) -> already_used first (B4)', await O(b2, [{ ticket_type_id: a.id, quantity: 1 }], { promo_code: 'five-off' }), 409, 'promo_code_already_used');
const P = (id, body, tok = owner.token) => api('PATCH', `${PC}/${id}`, { token: tok, body });
expect('lower max below used -> 409', await P(amt.id, { max_redemptions: 1 }), 409, 'max_redemptions_below_used'); expect('max = used ok', await P(amt.id, { max_redemptions: 2 }, staff.token), 200);
expect('cancel o4 releases', await api('POST', `/api/orders/${o4.body.order.id}/cancel`, { token: b3.token }), 200);
check('count went down by one (1)', (await rd(amt.id)).redemptions === 1, String((await rd(amt.id)).redemptions));
expect('the user can use the code again after cancel', await O(b3, [{ ticket_type_id: a.id, quantity: 1 }], { promo_code: 'five-off' }), 201);
// refund never releases
const p2 = await pay(b2.token, o2.body.order.id); const rf = await api('POST', `/api/orgs/${org.id}/orders/${o2.body.order.id}/refunds`, { token: owner.token, body: { ticket_ids: p2.body.tickets.map((t) => t.id) }, headers: { 'idempotency-key': key() } }); expect('refund whole order', rf, 201);
check('refund = price_paid + tax per ticket (499+84 + 400+52 = 1035), fee kept', rf.body?.refund?.amount_cents === 1035, JSON.stringify(rf.body?.refund));
check('refund does not release (count still 2)', (await rd(amt.id)).redemptions === 2, String((await rd(amt.id)).redemptions));
expect('refunded user still cannot reuse -> already_used', await O(b2, [{ ticket_type_id: a.id, quantity: 1 }], { promo_code: 'five-off' }), 409, 'promo_code_already_used');
// idempotency
const k = key(); const i1 = await O(b4, [{ ticket_type_id: z.id, quantity: 1 }], { promo_code: 'early-10' }, k); expect('order with key+code', i1, 201);
const i2 = await O(b4, [{ ticket_type_id: z.id, quantity: 1 }], { promo_code: 'EARLY-10' }, k); check('replay (other case) same body, not another redemption', i2.status === 201 && JSON.stringify(i2.body) === JSON.stringify(i1.body) && (await rd(p1.id)).redemptions === 2, `${i2.status} ${i2.code} ${(await rd(p1.id)).redemptions}`);
expect('same key, no code -> 409 idempotency_conflict', await O(b4, [{ ticket_type_id: z.id, quantity: 1 }], {}, k), 409, 'idempotency_conflict'); expect('same key, different code -> 409 idempotency_conflict', await O(b4, [{ ticket_type_id: z.id, quantity: 1 }], { promo_code: 'big-off' }, k), 409, 'idempotency_conflict');
const k2 = key(); await O(b4, [{ ticket_type_id: a.id, quantity: 1 }], {}, k2); expect('key used without code, now with code -> conflict', await O(b4, [{ ticket_type_id: a.id, quantity: 1 }], { promo_code: 'big-off' }, k2), 409, 'idempotency_conflict');
// free by code (100%) on a no-fee type: paid at once, redemption counts
const f = await O(b4, [{ ticket_type_id: z.id, quantity: 1 }], { promo_code: 'ab-1' }); check('100% on a no-fee ticket: free, paid at once, tickets issued', f.status === 201 && f.body.order.status === 'paid' && f.body.order.total_cents === 0 && f.body.tickets.length === 1 && f.body.tickets[0].price_paid_cents === 0, JSON.stringify(f.body?.order));
const f2 = await O(b3, [{ ticket_type_id: a.id, quantity: 1 }], { promo_code: 'ab-1' }); check('100% on a ticket with a fee is not free (pending, total 170)', f2.body?.order?.status === 'pending' && f2.body.order.total_cents === 170, JSON.stringify(f2.body?.order));
// editing
expect('PATCH code -> 400', await P(p1.id, { code: 'NEWCODE' }), 400, 'validation_error'); expect('PATCH discount_value -> 400', await P(p1.id, { discount_value: 20 }), 400, 'validation_error'); expect('PATCH starts_at -> 400', await P(p1.id, { starts_at: '2027-01-01T00:00:00Z' }), 400, 'validation_error'); expect('PATCH allowed + other -> 400', await P(p1.id, { active: false, discount_type: 'amount' }), 400, 'validation_error');
const pa = await P(p1.id, { active: false, ends_at: '2028-01-01T00:00:00Z', max_redemptions: 10 }, staff.token); check('PATCH the three fields', pa.status === 200 && pa.body.promo_code.active === false && pa.body.promo_code.ends_at === '2028-01-01T00:00:00Z' && pa.body.promo_code.max_redemptions === 10 && pa.body.promo_code.redemptions === 2);
expect('deactivated code no longer works', await O(b3, [{ ticket_type_id: z.id, quantity: 1 }], { promo_code: 'early-10' }), 400, 'invalid_promo_code');
expect('PATCH unknown promo -> 404', await P(crypto.randomUUID(), { active: true }), 404, 'not_found'); expect('PATCH promo via another event path -> 404', await api('PATCH', `${E}/${ev2.id}/promo-codes/${p1.id}`, { token: owner.token, body: { active: true } }), 404, 'not_found'); expect('outsider PATCH -> 404', await P(p1.id, { active: true }, out.token), 404, 'not_found');
expect('DELETE promo -> 404 (cannot be deleted)', await api('DELETE', `${PC}/${p1.id}`, { token: owner.token }), 404, 'not_found');
// ledger with a discount
const l = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).body; check('payment entries are order totals (2781, 1185)', l.items.filter((i) => i.type === 'payment').map((i) => i.amount_cents).join() === '2781,1185', JSON.stringify(l.items.map((i) => [i.type, i.amount_cents])));
summary();
