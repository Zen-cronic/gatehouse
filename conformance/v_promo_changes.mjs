// Promo codes, the parts the second promo landing changed: the window at its end, a
// lowered maximum, the list's page cap, the event scope on edits, the largest number,
// and a reused key with a code that cannot be used.
import { api, reg, mkOrg, mkEvent, mkTT, publish, order, pay, key, uniq, check, expect, summary, sleep } from './lib.mjs';
const owner = await reg('Opal Owner'); const org = await mkOrg(owner.token); const E = `/api/orgs/${org.id}/events`;
const ev = await mkEvent(owner.token, org.id); const tt = await mkTT(owner.token, org.id, ev.id, { quantity: 500, price_cents: 1000 }); await publish(owner.token, org.id, ev.id);
const ev2 = await mkEvent(owner.token, org.id); await mkTT(owner.token, org.id, ev2.id);
const PC = `${E}/${ev.id}/promo-codes`; const mk = (b) => api('POST', PC, { token: owner.token, body: { discount_type: 'percent', discount_value: 10, ...b } });
const O = (u, code, k = key()) => order(u.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }], k, code === undefined ? {} : { promo_code: code });
const P = (id, body, path = PC) => api('PATCH', `${path}/${id}`, { token: owner.token, body });
// the window at both ends
const endMs = Date.now() + 4000; const w = await mk({ code: 'closing', ends_at: new Date(endMs).toISOString() }); expect('code with a window that ends in 4 s', w, 201);
const u1 = await reg('Una One'); const u2 = await reg('Uri Two'); const u3 = await reg('Ugo Three');
expect('inside the window', await O(u1, 'closing'), 201);
await sleep(Math.max(0, endMs - Date.now()) + 600);
expect('at or after ends_at -> 400 invalid_promo_code', await O(u2, 'closing'), 400, 'invalid_promo_code');
const st = await mk({ code: 'opening', starts_at: new Date(Date.now() + 2500).toISOString() }); expect('before starts_at -> 400', await O(u2, 'opening'), 400, 'invalid_promo_code');
await sleep(3000); expect('from starts_at on it works', await O(u2, 'opening'), 201);
expect('PATCH ends_at to 1.5 s from now', await P(st.body.promo_code.id, { ends_at: new Date(Date.now() + 1500).toISOString() }), 200); await sleep(2200); expect('... and after it the code no longer works', await O(u3, 'opening'), 400, 'invalid_promo_code');
expect('PATCH ends_at before the stored starts_at -> 400', await P(st.body.promo_code.id, { ends_at: '2020-01-01T00:00:00Z' }), 400, 'validation_error');
expect('PATCH ends_at null clears it', await P(st.body.promo_code.id, { ends_at: null }), 200); expect('... and the code works again', await O(u3, 'opening'), 201);
// a lowered maximum, with paid, pending and cancelled orders
const m = (await mk({ code: 'limited', max_redemptions: 5 })).body.promo_code; const us = await Promise.all(Array.from({ length: 4 }, () => reg()));
const os = []; for (const u of us) os.push(await O(u, 'limited')); check('4 orders with the code', os.every((o) => o.status === 201));
await pay(us[0].token, os[0].body.order.id); await api('POST', `/api/orders/${os[3].body.order.id}/cancel`, { token: us[3].token });
const rd = async () => (await api('GET', `${PC}?limit=100`, { token: owner.token })).body.items.find((x) => x.id === m.id);
check('redemptions: 1 paid + 2 pending = 3 (the cancelled one released)', (await rd()).redemptions === 3, String((await rd()).redemptions));
expect('lower to 2 (below 3) -> 409 max_redemptions_below_used', await P(m.id, { max_redemptions: 2 }), 409, 'max_redemptions_below_used'); expect('bad value AND below used -> 400 first', await P(m.id, { max_redemptions: 0 }), 400, 'validation_error');
const lo = await P(m.id, { max_redemptions: 3 }); check('lower to exactly the count is allowed', lo.status === 200 && lo.body.promo_code.max_redemptions === 3 && lo.body.promo_code.redemptions === 3);
expect('now exhausted for a new buyer', await O(u1, 'limited'), 409, 'promo_code_exhausted');
expect('a pending holder cancels', await api('POST', `/api/orders/${os[1].body.order.id}/cancel`, { token: us[1].token }), 200); expect('the freed place can be taken', await O(u1, 'limited'), 201);
expect('null makes it unlimited', await P(m.id, { max_redemptions: null }), 200); expect('then another buyer gets in', await O(u2, 'limited'), 201);
expect('max_redemptions 2^53 -> 400', await mk({ code: 'huge', max_redemptions: 9007199254740992 }), 400, 'validation_error'); expect('max_redemptions 2^53 - 1 ok', await mk({ code: 'huge', max_redemptions: 9007199254740991 }), 201);
// the list: page size, cap, cursor; event scope
for (let i = 0; i < 6; i++) await mk({ code: `bulk-${i}` });
const l1 = await api('GET', `${PC}?limit=4`, { token: owner.token }); const l2 = await api('GET', `${PC}?limit=4&cursor=${encodeURIComponent(l1.body.next_cursor)}`, { token: owner.token });
check('list pages in creation order with no repeats', l1.body.items.length === 4 && l2.status === 200 && l1.body.items[0].code === 'CLOSING' && new Set([...l1.body.items, ...l2.body.items].map((x) => x.id)).size === 8);
expect('limit over 100 is treated as 100', await api('GET', `${PC}?limit=1000`, { token: owner.token }), 200); expect('limit 0 -> 400', await api('GET', `${PC}?limit=0`, { token: owner.token }), 400, 'validation_error'); expect('a cursor of another list -> 400', await api('GET', `${E}/${ev2.id}/promo-codes?cursor=${encodeURIComponent(l1.body.next_cursor)}`, { token: owner.token }), 400, 'validation_error');
check('another event\'s list is empty (codes are per event)', (await api('GET', `${E}/${ev2.id}/promo-codes`, { token: owner.token })).body.items.length === 0);
expect('PATCH through another event of the same org -> 404', await P(m.id, { active: false }, `${E}/${ev2.id}/promo-codes`), 404, 'not_found'); check('... and nothing changed', (await rd()).active === true);
// idempotency with a code that cannot be used
const k = key(); expect('order with a key and no code', await O(u3, undefined, k), 201);
expect('same key, an unusable code -> 400 invalid_promo_code (400 before 409)', await O(u3, 'no-such-code', k), 400, 'invalid_promo_code'); expect('same key, a usable code -> 409 idempotency_conflict', await O(u3, 'limited', k), 409, 'idempotency_conflict');
summary();
