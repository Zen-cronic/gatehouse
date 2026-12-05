// S-P5 (discount bounds; totals never negative) and S-P7 (who may call,
// code string handling, list cursors). SPEC.md Addendum B sections 1 and 2.
//   node security/promo-input.mjs
import {
  api, section, check, checkErr, summary, pricedEvent, mustPromo, promoCode, promosPath, promoPath, order, readPromo,
  registerUser, brief,
} from './promo-lib.mjs';

const w = await pricedEvent({ types: [{ price_cents: 1500, quantity: 500 }, { price_cents: 4000, quantity: 500 }] });
const [t1, t2] = w.types;
const tok = w.owner.token;
const P = promosPath(w.org.id, w.event.id);
const mk = (extra) => api('POST', P, { token: tok, body: { code: promoCode('IN'), discount_type: 'percent', discount_value: 10, ...extra } });

section('S-P5 discount bounds and totals');
for (const [label, extra, want] of [
  ['percent 0', { discount_value: 0 }, 400], ['percent 101', { discount_value: 101 }, 400], ['percent -5', { discount_value: -5 }, 400],
  ['percent 12.5', { discount_value: 12.5 }, 400], ['percent "50" string', { discount_value: '50' }, 400], ['percent 1e300', { discount_value: 1e300 }, 400],
  ['amount 0', { discount_type: 'amount', discount_value: 0 }, 400], ['amount -1', { discount_type: 'amount', discount_value: -1 }, 400],
  ['amount 2^53+2 (unsafe integer)', { discount_type: 'amount', discount_value: 2 ** 53 + 2 }, 400],
  ['amount 1e20', { discount_type: 'amount', discount_value: 1e20 }, 400],
  ['discount_type "fixed"', { discount_type: 'fixed' }, 400], ['discount_type missing', { discount_type: undefined }, 400],
  ['discount_value missing', { discount_value: undefined }, 400], ['discount_value null', { discount_value: null }, 400],
  ['percent 100', { discount_value: 100 }, 201], ['amount 2^31', { discount_type: 'amount', discount_value: 2 ** 31 }, 201],
]) {
  const r = await mk(extra);
  check(`create ${label}: ${want}`, r.status === want, brief(r));
}
const r53 = await mk({ discount_type: 'amount', discount_value: Number.MAX_SAFE_INTEGER });
console.log(`  info: amount MAX_SAFE_INTEGER on create: ${brief(r53)}`);
const totals = [];
async function orderTotal(label, promo, items) {
  const buyer = await registerUser();
  const r = await order(buyer.token, w.event.id, items, { promo });
  const o = r.body?.order;
  totals.push([label, r.status, o?.total_cents, o?.status]);
  check(`${label}: order ${r.status}, total_cents ${o?.total_cents} is a non-negative integer`, r.status === 201 && Number.isInteger(o.total_cents) && o.total_cents >= 0, brief(r));
  const fields = ['subtotal_cents', 'discount_cents', 'fees_cents'].every((k) => k in (o ?? {}));
  return { o, fields };
}
const full = 1500 + 4000;
const pct100 = await mustPromo(tok, w, { discount_value: 100 });
const huge = await mustPromo(tok, w, { discount_type: 'amount', discount_value: 2 ** 31 });
const t2only = await mustPromo(tok, w, { discount_value: 50, ticket_type_ids: [t2.id] });
const mixed = [{ ticket_type_id: t1.id, quantity: 1 }, { ticket_type_id: t2.id, quantity: 1 }];
const a = await orderTotal('percent 100 on a mixed order', pct100.code, mixed);
const b = await orderTotal('amount 2^31 on a mixed order', huge.code, mixed);
const c = await orderTotal('50% limited to type 2, mixed order', t2only.code, mixed);
for (const [x, label, want] of [[a, 'percent 100', 0], [b, 'amount > price', 0], [c, 'type-2-only 50%', 1500 + 2000]]) {
  if (!x.fields) check(`${label}: discount amount (want total ${want})`, null, `order has no subtotal/discount fields; total_cents ${x.o?.total_cents} (undiscounted ${full})`);
  else check(`${label}: total ${x.o.total_cents} == ${want}`, x.o.total_cents === want);
}
console.log(`  info: totals observed ${JSON.stringify(totals)}`);

section('S-P7 callers, code strings, cursors');
// Who may call
const stranger = await registerUser();
for (const [m, path, body] of [['GET', P], ['POST', P, { code: promoCode(), discount_type: 'percent', discount_value: 5 }], ['PATCH', promoPath(w.org.id, w.event.id, pct100.id), { active: false }]]) {
  checkErr(`${m} without a token is 401`, await api(m, path, { body }), 401, 'unauthenticated');
  checkErr(`${m} with a malformed token is 401`, await api(m, path, { body, token: 'not-a-token' }), 401, 'unauthenticated');
  checkErr(`${m} by a non-member is 404`, await api(m, path, { body, token: stranger.token }), 404, 'not_found');
}
checkErr('no token on an unknown org path is 401 (401 before 404)', await api('GET', promosPath('00000000-0000-4000-8000-000000000000', w.event.id)), 401, 'unauthenticated');
checkErr('order with a code but no token is 401', await order(undefined, w.event.id, mixed, { promo: pct100.code }), 401, 'unauthenticated');
check('pct100 still active after refused callers', (await readPromo(tok, w, pct100.id)).active === true);

// Code strings on create
for (const [label, code, want] of [
  ['3 chars', 'ABC', 400], ['33 chars', 'A'.repeat(33), 400], ['underscore', 'AB_CD', 400], ['percent sign', 'AB%CD', 400],
  ['space inside', 'AB CD', 400], ['leading space', ' ABCD', 400], ['unicode letter', 'CAFÉ1', 400], ['quote', "AB'CD", 400],
  ['NUL', 'AB\u0000CD', 400], ['number', 12345, 400], ['array', ['ABCD'], 400], ['object', { $ne: null }, 400], ['null', null, 400],
  ['100 KB string', 'A'.repeat(100_000), 400], ['4 chars', 'Ab-1', 201], ['32 chars', `Z${'b'.repeat(31)}`, 201],
]) {
  const t0 = performance.now();
  const r = await api('POST', P, { token: tok, body: { code, discount_type: 'percent', discount_value: 5 } });
  const ms = performance.now() - t0;
  check(`create code ${label}: ${want}${r.status === 201 ? ` (returned ${r.body.promo_code.code.length > 12 ? r.body.promo_code.code.slice(0, 8) + '...' : r.body.promo_code.code})` : ''}`, r.status === want && ms < 1000, `${brief(r)} ${ms.toFixed(0)}ms`);
}
const lower = await api('POST', P, { token: tok, body: { code: 'ab-1', discount_type: 'percent', discount_value: 5 } });
checkErr('same code in another case is 409 promo_code_taken', lower, 409, 'promo_code_taken');
const w2 = await pricedEvent({ types: [{ price_cents: 1000, quantity: 10 }] });
const otherEv = await api('POST', promosPath(w2.org.id, w2.event.id), { token: w2.owner.token, body: { code: 'AB-1', discount_type: 'percent', discount_value: 5 } });
check('same code on another event is allowed (201)', otherEv.status === 201, brief(otherEv));
const ret = (await api('GET', P, { token: tok })).body.items.find((p) => p.code.toUpperCase() === 'AB-1');
check('code is returned in upper case', ret?.code === 'AB-1', ret?.code);

// Code strings on order
const base = await mustPromo(tok, w, { code: 'SQLPROBE-ABCD' });
const one = [{ ticket_type_id: t1.id, quantity: 1 }];
for (const [label, code, want, wcode] of [
  ['exact lower case', 'sqlprobe-abcd', 201], ['LIKE % wildcard', 'SQLPROBE%', 400, 'invalid_promo_code'], ['LIKE _ wildcard', 'SQLPROBE-ABC_', 400, 'invalid_promo_code'],
  ['regex .*', 'SQLPROBE.*', 400, 'invalid_promo_code'], ["SQL ' OR '1'='1", "x' OR '1'='1", 400], ['trailing space', 'SQLPROBE-ABCD ', 400],
  ['fullwidth letters', 'ＳＱＬＰＲＯＢＥ-ＡＢＣＤ', 400], ['number', 1234, 400], ['object', { $ne: null }, 400], ['array', ['SQLPROBE-ABCD'], 400],
  ['boolean', true, 400], ['empty string', '', 400], ['100 KB string', 'A'.repeat(100_000), 400],
]) {
  const buyer = await registerUser();
  const t0 = performance.now();
  const r = await order(buyer.token, w.event.id, one, { promo: code });
  const ms = performance.now() - t0;
  const ok = r.status === want && (!wcode || r.body?.error?.code === wcode) && ms < 1000;
  check(`order code ${label}: ${want}${wcode ? ` ${wcode}` : ''}`, ok, `${brief(r)} ${ms.toFixed(0)}ms`);
}
const nullBuyer = await registerUser();
const rn = await order(nullBuyer.token, w.event.id, one, { promo: null });
console.log(`  info: promo_code null on order: ${brief(rn)}`);
const ri = await order((await registerUser()).token, w.event.id, one, { promo: 'sqlprobe-abcd'.replace('b', 'ı') });
check('dotless i (\\u0131) does not match B... code with i (no Unicode case folding into ASCII)', ri.status === 400, brief(ri));
const mi = await mustPromo(tok, w, { code: 'MIKE-KILO' });
const rk2 = await order((await registerUser()).token, w.event.id, one, { promo: 'MIKE-KILO' });
check('Kelvin sign (\\u212A) is not folded to K', rk2.status === 400, brief(rk2));
const rI = await order((await registerUser()).token, w.event.id, one, { promo: 'MİKE-KILO' });
check('dotted capital I (\\u0130) is not folded to I', rI.status === 400, brief(rI));
void mi; void base;

// Cursors
for (let i = 0; i < 3; i++) await mustPromo(tok, w);
const p1 = await api('GET', `${P}?limit=1`, { token: tok });
const cur = p1.body?.next_cursor;
check('list with limit=1 returns a cursor', p1.status === 200 && typeof cur === 'string');
const evB = await pricedEvent({ types: [{ price_cents: 1000, quantity: 10 }] });
await mustPromo(evB.owner.token, evB);
const foreign = await api('GET', `${promosPath(evB.org.id, evB.event.id)}?limit=100&cursor=${encodeURIComponent(cur)}`, { token: evB.owner.token });
const leaked = (foreign.body?.items ?? []).some((p) => p.event_id === w.event.id);
check('org B owner using org A cursor on their own event: 400 or no org A items', !leaked && (foreign.status === 400 || foreign.status === 200), `${brief(foreign)} leaked ${leaked}`);
console.log(`  info: foreign cursor on another event answered ${foreign.status}`);
const otherEvSameOrg = await api('GET', `${promosPath(w2.org.id, w2.event.id)}?cursor=${encodeURIComponent(cur)}`, { token: w2.owner.token });
check('cursor reused on another org event never returns the first event items', !(otherEvSameOrg.body?.items ?? []).some((p) => p.event_id === w.event.id), brief(otherEvSameOrg));
const strangerCur = await api('GET', `${P}?cursor=${encodeURIComponent(cur)}`, { token: stranger.token });
checkErr('non-member with a valid cursor is 404', strangerCur, 404, 'not_found');
checkErr('garbage cursor is 400', await api('GET', `${P}?cursor=AAAA`, { token: tok }), 400);
checkErr("cursor with SQL is 400", await api('GET', `${P}?cursor=${encodeURIComponent("' OR 1=1 --")}`, { token: tok }), 400);
checkErr('limit=0 is 400', await api('GET', `${P}?limit=0`, { token: tok }), 400);
const big = await api('GET', `${P}?limit=100000`, { token: tok });
check('limit=100000 is treated as 100', big.status === 200 && big.body.items.length <= 100, brief(big));
let walked = [], c2 = null;
for (let i = 0; i < 50; i++) {
  const r = await api('GET', `${P}?limit=2${c2 ? `&cursor=${encodeURIComponent(c2)}` : ''}`, { token: tok });
  walked.push(...r.body.items.map((p) => p.id)); c2 = r.body.next_cursor; if (!c2) break;
}
check('walking the list with limit=2 gives every code once, all of this event', new Set(walked).size === walked.length && walked.length === big.body.items.length);
summary();
