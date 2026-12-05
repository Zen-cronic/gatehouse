import { api, reg, mkOrg, mkEvent, mkTT, publish, order, pay, buy, addMember, key, uniq, check, expect, summary, sleep } from './lib.mjs';
const poll = async (fn, ms = 6000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(300); } };
const X = (tok, id, to, extra = {}) => api('POST', `/api/tickets/${id}/transfer`, { token: tok, body: { to_email: to, ...extra } });
const G = (tok, id) => api('GET', `/api/tickets/${id}`, { token: tok });
const torontoLocal = (ms) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`; };
const owner = await reg('Owner Transfers'); const org = await mkOrg(owner.token); const E = `/api/orgs/${org.id}/events`;
const staff = await reg('Staff Door'); await addMember(owner.token, org.id, staff.email, 'staff');
const ev = await mkEvent(owner.token, org.id, { tax_rate_bps: 1300 }); const tt = await mkTT(owner.token, org.id, ev.id, { price_cents: 999, fee_cents: 150, quantity: 20 }); await publish(owner.token, org.id, ev.id);
const wh = await api('POST', `/api/orgs/${org.id}/webhooks`, { token: owner.token, body: { url: 'https://conformance-check.invalid/t', events: ['ticket.transferred'] } }); expect('webhook accepts ticket.transferred', wh, 201);
const b = await reg('Buyer Bea'); const r1 = await reg('Recipient One'); const r2 = await reg('Recipient Two'); const stranger = await reg('Stranger');
const got = await buy(b.token, ev.id, tt.id, 4); const [t1, t2, t3, t4] = got.tickets;
// read
const g = await G(b.token, t1.id); expect('holder reads ticket', g, 200); check('{ticket} with code, transfer_count 0', g.body?.ticket?.code === t1.code && g.body.ticket.transfer_count === 0 && Object.keys(g.body).join() === 'ticket', JSON.stringify(Object.keys(g.body?.ticket ?? {})));
expect('stranger reads -> 404', await G(stranger.token, t1.id), 404, 'not_found'); expect('org owner (not holder) reads -> 404', await G(owner.token, t1.id), 404, 'not_found'); expect('staff reads -> 404', await G(staff.token, t1.id), 404, 'not_found');
expect('no token read -> 401', await api('GET', `/api/tickets/${t1.id}`), 401, 'unauthenticated'); expect('no token transfer -> 401', await api('POST', `/api/tickets/${t1.id}/transfer`, { body: { to_email: 'x@example.com' } }), 401, 'unauthenticated');
expect('unknown ticket -> 404', await G(b.token, crypto.randomUUID()), 404, 'not_found'); expect('stranger transfers w/ bad body -> 404 first', await X(stranger.token, t1.id, 'not-an-email'), 404, 'not_found'); expect('owner transfers buyer ticket -> 404', await X(owner.token, t1.id, r1.email), 404, 'not_found');
// body rules
expect('to_email invalid -> 400', await X(b.token, t1.id, 'nope'), 400, 'validation_error'); expect('to_email own -> 400', await X(b.token, t1.id, b.email), 400, 'validation_error'); expect('to_email own upper case -> 400', await X(b.token, t1.id, b.email.toUpperCase()), 400, 'validation_error');
expect('missing to_email -> 400', await api('POST', `/api/tickets/${t1.id}/transfer`, { token: b.token, body: {} }), 400, 'validation_error'); expect('unknown field -> 400', await X(b.token, t1.id, r1.email, { note: 'x' }), 400, 'validation_error');
// transfer 1: to an account, upper-case address
const x1 = await X(b.token, t1.id, r1.email.toUpperCase()); expect('transfer -> 200', x1, 200); const xt = x1.body?.ticket ?? {};
check('answer: holder_email = to_email (lower), transfer_count 1, same id/order, no code', xt.holder_email === r1.email && xt.transfer_count === 1 && xt.id === t1.id && xt.order_id === t1.order_id && !('code' in xt), JSON.stringify(xt).slice(0, 300));
check('keeps everything it cost', ['price_cents', 'price_paid_cents', 'fee_cents', 'tax_cents'].every((k) => xt[k] === t1[k]) && xt.price_paid_cents === 999 && xt.fee_cents === 150 && xt.tax_cents === 149, JSON.stringify([xt.price_paid_cents, xt.fee_cents, xt.tax_cents]));
expect('previous holder (buyer) reads -> 404', await G(b.token, t1.id), 404, 'not_found'); expect('previous holder transfers again -> 404', await X(b.token, t1.id, r2.email), 404, 'not_found');
const n1 = await G(r1.token, t1.id); check('new holder reads with a NEW code', n1.status === 200 && n1.body.ticket.code && n1.body.ticket.code !== t1.code && n1.body.ticket.code.length >= 22, String(n1.status));
const mt1 = (await api('GET', '/api/me/tickets', { token: r1.token })).body.items; const mtb = (await api('GET', '/api/me/tickets', { token: b.token })).body.items;
check('me/tickets: new holder has it (with code), buyer no longer', mt1.some((t) => t.id === t1.id && t.code === n1.body.ticket.code) && !mtb.some((t) => t.id === t1.id) && mtb.length === 3, `${mt1.length} ${mtb.length}`);
// who sees the code
const od = (await api('GET', `/api/orders/${t1.order_id}`, { token: b.token })).body; const ot = od.tickets.find((t) => t.id === t1.id);
check('buyer order read: 4 tickets, passed-on one without code, holder_email shown, own with code', od.tickets.length === 4 && !('code' in ot) && ot.holder_email === r1.email && od.tickets.filter((t) => 'code' in t).length === 3, JSON.stringify(Object.keys(ot)));
const mo = (await api('GET', '/api/me/orders', { token: b.token })).body.items.find((o) => o.id === t1.order_id); const mot = mo?.tickets?.find((t) => t.id === t1.id);
check('me/orders: shows every ticket, passed-on one without code', mo?.tickets?.length === 4 && mot && !('code' in mot) && mot.holder_email === r1.email, JSON.stringify(mo && Object.keys(mo)));
const so = (await api('GET', `/api/orders/${t1.order_id}`, { token: staff.token })).body; check('org staff order read: new code visible', so.tickets.find((t) => t.id === t1.id).code === n1.body.ticket.code);
const at = (await api('GET', `${E}/${ev.id}/attendees?q=${encodeURIComponent(r1.email)}`, { token: staff.token })).body.items; check('attendee list shows current holder (search by new email)', at.length === 1 && at[0].id === t1.id && at[0].holder_email === r1.email, JSON.stringify(at.map((a) => a.holder_email)));
console.log('attendee holder_name after transfer to an account:', JSON.stringify(at[0]?.holder_name), '| ticket holder_name:', JSON.stringify(n1.body.ticket.holder_name));
const csv = (await api('GET', `${E}/${ev.id}/attendees.csv`, { token: staff.token })).text; check('export shows current holder, no codes', csv.includes(`${t1.id},${r1.email}`) && !csv.includes(n1.body.ticket.code) && !csv.includes(t1.code), csv.split('\r\n').slice(0, 2).join(' / '));
// codes at the door
expect('old code -> 404', await api('POST', `${E}/${ev.id}/check-in`, { token: staff.token, body: { code: t1.code } }), 404, 'not_found');
// limit: 3 transfers, 4th 409; recipient without account
const nobody = `${uniq('noacct')}@example.com`;
expect('transfer 2 (to no-account)', await X(r1.token, t1.id, nobody), 200);
expect('r1 no longer holder', await G(r1.token, t1.id), 404, 'not_found');
const late = await api('POST', '/api/auth/register', { body: { email: nobody, password: 'longer-than-ten', name: 'Late Joiner' } }); const lt = late.body.token;
const g3 = await G(lt, t1.id); check('recipient who registers later is the holder (count 2)', g3.status === 200 && g3.body.ticket.transfer_count === 2);
expect('transfer 3 (back to the buyer is allowed)', await X(lt, t1.id, b.email), 200);
const g4 = await G(b.token, t1.id); check('buyer holds again, count 3, sees code in order read again', g4.status === 200 && g4.body.ticket.transfer_count === 3 && 'code' in (await api('GET', `/api/orders/${t1.order_id}`, { token: b.token })).body.tickets.find((t) => t.id === t1.id));
expect('4th transfer -> 409 transfer_limit_reached', await X(b.token, t1.id, r2.email), 409, 'transfer_limit_reached');
expect('4th with bad email -> 400 first', await X(b.token, t1.id, 'bad'), 400, 'validation_error');
expect('final code checks in', await api('POST', `${E}/${ev.id}/check-in`, { token: staff.token, body: { code: g4.body.ticket.code } }), 200);
expect('checked-in at limit -> ticket_checked_in (state before limit)', await X(b.token, t1.id, r2.email), 409, 'ticket_checked_in');
// fees: refund of a transferred ticket
expect('transfer t2 to r2', await X(b.token, t2.id, r2.email), 200);
const rf = await api('POST', `/api/orgs/${org.id}/orders/${t2.order_id}/refunds`, { token: owner.token, body: { ticket_ids: [t2.id] }, headers: { 'idempotency-key': key() } }); expect('refund transferred ticket', rf, 201);
check('refund amount = price_paid + tax (1148), fee kept', rf.body?.refund?.amount_cents === 1148 && rf.body.order.user_id === b.user.id, JSON.stringify(rf.body?.refund));
const v2 = await G(r2.token, t2.id); check('void for its new holder, refunded_cents 1148', v2.status === 200 && v2.body.ticket.status === 'void' && v2.body.ticket.refunded_cents === 1148, JSON.stringify([v2.status, v2.body?.ticket?.status, v2.body?.ticket?.refunded_cents]));
expect('transfer void ticket -> 409 ticket_void', await X(r2.token, t2.id, r1.email), 409, 'ticket_void');
expect('void ticket to self -> 400 first', await X(r2.token, t2.id, r2.email), 400, 'validation_error');
const l = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).body; check('ledger: one refund entry 1148 for the buyer order', l.items.filter((i) => i.type === 'refund').length === 1 && l.summary.refunded_cents === 1148 && l.summary.fees_cents === 600, JSON.stringify(l.summary));
// webhook: delivery attempts list for the owner's webhook
const del = await poll(async () => { const d = (await api('GET', `/api/orgs/${org.id}/webhooks/${wh.body.webhook.id}/deliveries?limit=100`, { token: owner.token })).body.items; return new Set(d.map((x) => x.event_id)).size >= 4 ? d : null; }, 15000);
check('4 ticket.transferred events reached the owner webhook (attempts listed)', del && new Set(del.map((x) => x.event_id)).size === 4 && del.every((x) => x.event_type === 'ticket.transferred'), JSON.stringify(del && del.map((x) => [x.event_type, x.attempt, x.status_code])));
// imported ticket, draft event
const dr = await mkEvent(owner.token, org.id); await mkTT(owner.token, org.id, dr.id);
const fd = new FormData(); fd.append('file', new Blob([`email,name,ticket_type\n${r1.email},Rae One,General\n`], { type: 'text/csv' }), 'a.csv'); await api('POST', `${E}/${dr.id}/attendees/import`, { token: owner.token, form: fd });
const imp = (await api('GET', '/api/me/tickets', { token: r1.token })).body.items.find((t) => t.event_id === dr.id); check('imported ticket is held by the account with that email', !!imp);
if (imp) expect('transfer on a draft event -> 409 transfer_closed', await X(r1.token, imp.id, r2.email), 409, 'transfer_closed');
// started event; cancelled event
const startMs = Date.now() + 6000; const soon = await mkEvent(owner.token, org.id, { starts_at_local: torontoLocal(startMs), ends_at_local: torontoLocal(startMs + 3600000) }); const stt = await mkTT(owner.token, org.id, soon.id); await publish(owner.token, org.id, soon.id);
const sg = await buy(b.token, soon.id, stt.id, 1);
await sleep(Math.max(0, Date.parse(soon.starts_at) - Date.now()) + 1200);
expect('transfer after the event started -> 409 transfer_closed', await X(b.token, sg.tickets[0].id, r1.email), 409, 'transfer_closed');
expect('holder still reads the ticket after start', await G(b.token, sg.tickets[0].id), 200);
expect('cancel event', await api('POST', `${E}/${ev.id}/cancel`, { token: owner.token }), 200);
expect('transfer on cancelled event -> ticket_void (B12)', await X(b.token, t3.id, r1.email), 409, 'ticket_void');
const c3 = await G(b.token, t3.id); check('cancel refunds price+fee+tax on ticket (1298)', c3.body?.ticket?.refunded_cents === 1298, JSON.stringify(c3.body?.ticket?.refunded_cents));
summary();
