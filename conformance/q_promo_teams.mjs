import { api, reg, mkOrg, mkEvent, mkTT, publish, order, pay, addMember, key, uniq, check, expect, summary, sleep } from './lib.mjs';
const poll = async (fn, ms = 5000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(250); } };
const owner = await reg('Owner PT'); const org = await mkOrg(owner.token); const E = `/api/orgs/${org.id}/events`; const T = `/api/orgs/${org.id}/teams`;
const mk = async (n) => { const u = await reg(n); await addMember(owner.token, org.id, u.email, 'staff'); return u; };
const mMusic = await mk('Member Music'); const mSports = await mk('Member Sports'); const loose = await mk('Staff Loose');
const music = (await api('POST', T, { token: owner.token, body: { name: 'Music' } })).body.team; const jazz = (await api('POST', T, { token: owner.token, body: { name: 'Jazz', parent_team_id: music.id } })).body.team; const sports = (await api('POST', T, { token: owner.token, body: { name: 'Sports' } })).body.team;
await api('POST', `${T}/${music.id}/members`, { token: owner.token, body: { user_id: mMusic.user.id, role: 'member' } }); await api('POST', `${T}/${sports.id}/members`, { token: owner.token, body: { user_id: mSports.user.id, role: 'member' } });
const evJ = await mkEvent(owner.token, org.id, { team_id: jazz.id }); const ttJ = await mkTT(owner.token, org.id, evJ.id, { quantity: 1, price_cents: 1000 }); await publish(owner.token, org.id, evJ.id);
const evN = await mkEvent(owner.token, org.id); await mkTT(owner.token, org.id, evN.id);
const body = () => ({ code: uniq('t').slice(0, 20), discount_type: 'percent', discount_value: 10 });
const PJ = `${E}/${evJ.id}/promo-codes`; const PN = `${E}/${evN.id}/promo-codes`;
const cj = await api('POST', PJ, { token: mMusic.token, body: body() }); expect('team member creates on an event in their subtree', cj, 201);
expect('staff in another team: create -> 404', await api('POST', PJ, { token: mSports.token, body: body() }), 404, 'not_found'); expect('... list -> 404', await api('GET', PJ, { token: mSports.token }), 404, 'not_found'); expect('... patch -> 404', await api('PATCH', `${PJ}/${cj.body.promo_code.id}`, { token: mSports.token, body: { active: false } }), 404, 'not_found'); expect('... with a bad body -> 404 first', await api('POST', PJ, { token: mSports.token, body: {} }), 404, 'not_found');
expect('staff in another team on a no-team event: create ok (covers)', await api('POST', PN, { token: mSports.token, body: body() }), 201); expect('staff in no team: any event', await api('POST', PJ, { token: loose.token, body: body() }), 201); expect('team member lists', await api('GET', PJ, { token: mMusic.token }), 200);
// the uncovered staff member can still BUY with the code (public route)
const code = cj.body.promo_code.code; const o = await order(mSports.token, evJ.id, [{ ticket_type_id: ttJ.id, quantity: 1 }], key(), { promo_code: code }); check('uncovered staff buys with the code as a buyer', o.status === 201 && o.body.order.discount_cents === 100 && o.body.order.total_cents === 900, JSON.stringify(o.body?.order));
// waitlist promotion never uses a code
const w = await reg('Waiter PT'); expect('join waitlist', await api('POST', `/api/events/${evJ.id}/ticket-types/${ttJ.id}/waitlist`, { token: w.token }), 201);
expect('cancel releases the unit and the redemption', await api('POST', `/api/orders/${o.body.order.id}/cancel`, { token: mSports.token }), 200);
const wo = await poll(async () => (await api('GET', '/api/me/orders', { token: w.token })).body.items[0]); check('promoted order has no discount (full price 1000)', wo && wo.discount_cents === 0 && wo.total_cents === 1000 && wo.subtotal_cents === 1000, JSON.stringify(wo));
const pc = (await api('GET', PJ, { token: owner.token })).body.items.find((x) => x.code === code); check('redemptions back to 0 after the cancel; promotion did not count', pc.redemptions === 0, String(pc.redemptions));
// races: max_redemptions 3 with 10 buyers at once; one user 5 orders at once
const ev = await mkEvent(owner.token, org.id); const tt = await mkTT(owner.token, org.id, ev.id, { quantity: 100 }); await publish(owner.token, org.id, ev.id);
const lim = (await api('POST', `${E}/${ev.id}/promo-codes`, { token: owner.token, body: { code: 'race-3', discount_type: 'amount', discount_value: 100, max_redemptions: 3 } })).body.promo_code;
const buyers = await Promise.all(Array.from({ length: 10 }, () => reg()));
const rs = await Promise.all(buyers.map((u) => order(u.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }], key(), { promo_code: 'race-3' })));
const tally = {}; for (const r of rs) { const k2 = `${r.status} ${r.code ?? ''}`.trim(); tally[k2] = (tally[k2] || 0) + 1; }
check('10 at once on max 3: exactly 3 x 201, 7 x promo_code_exhausted', tally['201'] === 3 && tally['409 promo_code_exhausted'] === 7, JSON.stringify(tally));
const one = (await api('POST', `${E}/${ev.id}/promo-codes`, { token: owner.token, body: { code: 'once', discount_type: 'amount', discount_value: 100 } })).body.promo_code; const u = buyers[0];
const r5 = await Promise.all(Array.from({ length: 5 }, () => order(u.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }], key(), { promo_code: 'once' }))); const t5 = {}; for (const r of r5) { const k2 = `${r.status} ${r.code ?? ''}`.trim(); t5[k2] = (t5[k2] || 0) + 1; }
check('one user, 5 orders at once with one code: 1 x 201, 4 x promo_code_already_used', t5['201'] === 1 && t5['409 promo_code_already_used'] === 4, JSON.stringify(t5));
const fin = (await api('GET', `${E}/${ev.id}/promo-codes`, { token: owner.token })).body.items; check('counts: race-3 = 3, once = 1', fin.find((x) => x.id === lim.id).redemptions === 3 && fin.find((x) => x.id === one.id).redemptions === 1);
summary();
