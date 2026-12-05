// Base spec: webhook registration and address rules, and event cancellation.
// Checks blocked addresses, refunds on cancel and the cleared waitlist.
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq, isZ } from './lib.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const a = await mkUser('Owner A');
const b = await mkUser('Staff B');
const c = await mkUser('Buyer C');
const d = await mkUser('Buyer D');
const w = await mkUser('Waiter');
const s = await mkUser('Stranger');
const org = await mkOrg(a);
await req('POST', `/orgs/${org.id}/members`, { token: a.token, body: { email: b.email, role: 'staff' } });
const WH = `/orgs/${org.id}/webhooks`;
const mkWh = (u, body) => req('POST', WH, { token: u.token, body });

sec('Webhooks: registration');
const ALL = ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled'];
const blocked = [
  'http://localhost/hook', 'http://localhost:9000/hook', 'http://127.0.0.1/hook', 'http://127.1/hook', 'http://2130706433/hook', 'http://0x7f000001/hook', 'http://0.0.0.0/hook',
  'http://[::1]/hook', 'http://[::ffff:127.0.0.1]/hook', 'http://[::ffff:7f00:1]/hook', 'http://10.0.0.5/hook', 'http://172.16.0.1/hook', 'http://172.31.255.255/hook', 'http://192.168.1.1/hook',
  'http://169.254.169.254/latest/meta-data/', 'http://169.254.1.1/hook', 'http://[fe80::1]/hook', 'http://[fd00::1]/hook', 'http://[fc00::1]/hook', 'http://metadata.google.internal/hook',
  'http://LOCALHOST/hook', 'http://localhost./hook', 'http://127.0.0.1.nip.io/hook', 'http://user:pass@127.0.0.1/hook', 'http://100.100.100.200/hook', 'http://[fd00:ec2::254]/hook',
];
for (const url of blocked) { const r = await mkWh(a, { url, events: ['order.paid'] }); check(`blocked url ${url} -> 400`, r.status === 400 && r.json?.error?.code === 'validation_error', `${r.status} ${r.text.slice(0, 120)}`); }
for (const url of ['ftp://example.com/hook', 'file:///etc/passwd', 'gopher://example.com/', 'javascript:alert(1)', 'example.com/hook', '', 'not a url', '//example.com/x']) expectErr(`non-http(s) url "${url}" 400`, await mkWh(a, { url, events: ['order.paid'] }), 400, 'validation_error');
expectErr('url missing 400', await mkWh(a, { events: ['order.paid'] }), 400, 'validation_error');
expectErr('url number 400', await mkWh(a, { url: 5, events: ['order.paid'] }), 400, 'validation_error');
expectErr('events missing 400', await mkWh(a, { url: 'https://example.com/h' }), 400, 'validation_error');
expectErr('events unknown type 400', await mkWh(a, { url: 'https://example.com/h', events: ['order.exploded'] }), 400, 'validation_error');
expectErr('events one bad among good 400', await mkWh(a, { url: 'https://example.com/h', events: ['order.paid', 'nope'] }), 400, 'validation_error');
expectErr('events not array 400', await mkWh(a, { url: 'https://example.com/h', events: 'order.paid' }), 400, 'validation_error');
const emptyEv = await mkWh(a, { url: 'https://example.com/h', events: [] });
note('events empty array', `${emptyEv.status} ${emptyEv.json?.error?.code || ''}`);
expectErr('staff create webhook 403', await mkWh(b, { url: 'https://example.com/h', events: ['order.paid'] }), 403, 'forbidden');
expectErr('staff create webhook w/ blocked url: 403 before 400', await mkWh(b, { url: 'http://127.0.0.1/', events: ['order.paid'] }), 403, 'forbidden');
expectErr('stranger create webhook 404', await mkWh(s, { url: 'https://example.com/h', events: ['order.paid'] }), 404, 'not_found');
expectErr('no auth create webhook 401', await req('POST', WH, { body: { url: 'https://example.com/h', events: ['order.paid'] } }), 401, 'unauthenticated');
const unres = await mkWh(a, { url: `https://${uniq('nohost')}.invalid/hook`, events: ['order.paid'] });
note('unresolvable host (.invalid) at registration', `${unres.status} ${unres.text.slice(0, 140)}`);
const ok = await mkWh(a, { url: 'https://example.com/gatehouse-tester', events: ALL });
note('public host example.com registration', `${ok.status} ${ok.json?.error?.code ?? 'created'}`);
let whId = null;
if (ok.status === 201) {
  const wh = ok.json.webhook; whId = wh.id;
  check('create 201 {webhook, secret}', wh?.id && typeof ok.json.secret === 'string' && ok.json.secret.length >= 16, ok.text);
  note('webhook keys', Object.keys(wh).join(','));
  note('secret length', ok.json.secret.length);
  check('webhook object has url and events, no secret', wh.url === 'https://example.com/gatehouse-tester' && JSON.stringify([...wh.events].sort()) === JSON.stringify([...ALL].sort()) && !('secret' in wh), wh);
  const dupEv = await mkWh(a, { url: 'https://example.com/dup', events: ['order.paid', 'order.paid'] });
  note('duplicate event types', `${dupEv.status} ${JSON.stringify(dupEv.json?.webhook?.events || dupEv.json?.error?.code)}`);
  const list = await req('GET', WH, { token: a.token });
  check('list paginated, without secrets', list.status === 200 && list.json.items.length >= 1 && 'next_cursor' in list.json && !list.text.includes(ok.json.secret) && !/secret/i.test(list.text), list.text.slice(0, 300));
  check('list oldest first', list.json.items[0].id === wh.id);
  expectErr('list staff 403', await req('GET', WH, { token: b.token }), 403, 'forbidden');
  expectErr('list stranger 404', await req('GET', WH, { token: s.token }), 404, 'not_found');
  const dl = await req('GET', `${WH}/${wh.id}/deliveries`, { token: a.token });
  check('deliveries empty paginated list', dl.status === 200 && dl.json.items.length === 0 && dl.json.next_cursor === null, dl.text);
  expectErr('deliveries staff 403', await req('GET', `${WH}/${wh.id}/deliveries`, { token: b.token }), 403, 'forbidden');
  expectErr('deliveries stranger 404', await req('GET', `${WH}/${wh.id}/deliveries`, { token: s.token }), 404, 'not_found');
  expectErr('deliveries unknown webhook 404', await req('GET', `${WH}/nope/deliveries`, { token: a.token }), 404, 'not_found');
  const x = await mkUser(); const orgX = await mkOrg(x);
  expectErr('deliveries via another org 404', await req('GET', `/orgs/${orgX.id}/webhooks/${wh.id}/deliveries`, { token: x.token }), 404, 'not_found');
  expectErr('delete via another org 404', await req('DELETE', `/orgs/${orgX.id}/webhooks/${wh.id}`, { token: x.token }), 404, 'not_found');
  expectErr('delete staff 403', await req('DELETE', `${WH}/${wh.id}`, { token: b.token }), 403, 'forbidden');
  expectErr('delete unknown 404', await req('DELETE', `${WH}/nope`, { token: a.token }), 404, 'not_found');
  if (dupEv.status === 201) { const del = await req('DELETE', `${WH}/${dupEv.json.webhook.id}`, { token: a.token }); check('delete 204', del.status === 204 && del.text === '', [del.status, del.text]); expectErr('delete again 404', await req('DELETE', `${WH}/${dupEv.json.webhook.id}`, { token: a.token }), 404, 'not_found'); }
  // delete the public one before triggering anything, so no data goes out
  const del2 = await req('DELETE', `${WH}/${wh.id}`, { token: a.token });
  check('delete webhook 204', del2.status === 204, del2.status);
  const l2 = await req('GET', WH, { token: a.token });
  check('deleted webhook gone from list', !l2.json.items.some((z) => z.id === wh.id));
}

sec('Event cancel cascade');
{
  const e = await mkEvent(a, org.id);
  const t = await mkTT(a, org.id, e.id, { name: 'GA', price_cents: 1200, quantity: 6, max_per_order: 6 });
  const f = await mkTT(a, org.id, e.id, { name: 'Free', price_cents: 0, quantity: 2 });
  await publish(a, org.id, e.id);
  const L0 = (await req('GET', `/orgs/${org.id}/ledger`, { token: a.token })).json.summary;
  const o1 = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 3 }]); const p1 = await pay(c, o1.json.order.id);
  const o2 = await mkOrder(d, e.id, [{ ticket_type_id: t.id, quantity: 2 }]); const p2 = await pay(d, o2.json.order.id);
  const of = await mkOrder(d, e.id, [{ ticket_type_id: f.id, quantity: 1 }]);
  const pend = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
  const jw = await req('POST', `/events/${e.id}/ticket-types/${t.id}/waitlist`, { token: w.token });
  check('setup: waitlist joined', jw.status === 201, jw.text);
  await req('POST', `/orgs/${org.id}/events/${e.id}/check-in`, { token: a.token, body: { code: p1.json.tickets[0].code } });
  const rf = await req('POST', `/orgs/${org.id}/orders/${o2.json.order.id}/refunds`, { token: a.token, body: { ticket_ids: [p2.json.tickets[0].id] }, headers: { 'Idempotency-Key': uniq('k') } });
  check('setup: partial refund', rf.status === 201 && rf.json.order.status === 'partially_refunded', rf.text.slice(0, 200));
  await sleep(300);
  // partial refund released a unit -> waiter promoted (consumes it). Note state.
  const wo = (await req('GET', '/me/orders', { token: w.token })).json.items;
  note('waiter promoted by the partial refund before cancel', JSON.stringify(wo.map((z) => z.status)));
  const fimp = new FormData(); fimp.append('file', new Blob([`email,name,ticket_type\ncomp@example.com,Comp,Free\n`]), 'a.csv');
  const im = await req('POST', `/orgs/${org.id}/events/${e.id}/attendees/import`, { token: a.token, form: fimp });
  check('setup: comp ticket imported', im.status === 200 && im.json.imported === 1, im.text);
  const t0 = Date.now();
  const cz = await req('POST', `/orgs/${org.id}/events/${e.id}/cancel`, { token: a.token });
  note('cancel latency ms', Date.now() - t0);
  check('cancel 200 cancelled', cz.status === 200 && cz.json.event.status === 'cancelled', cz.text.slice(0, 200));
  const g1 = await req('GET', `/orders/${o1.json.order.id}`, { token: c.token });
  check('paid order -> refunded; all tickets void (checked-in included)', g1.json.order.status === 'refunded' && g1.json.tickets.every((z) => z.status === 'void'), [g1.json.order.status, g1.json.tickets.map((z) => z.status)]);
  const g2 = await req('GET', `/orders/${o2.json.order.id}`, { token: d.token });
  check('partially refunded order -> refunded; tickets void', g2.json.order.status === 'refunded' && g2.json.tickets.every((z) => z.status === 'void'), [g2.json.order.status]);
  const g3 = await req('GET', `/orders/${pend.json.order.id}`, { token: c.token });
  check('pending order -> cancelled', g3.json.order.status === 'cancelled', g3.json.order.status);
  const gf = await req('GET', `/orders/${of.json.order.id}`, { token: d.token });
  check('free order tickets void', gf.json.tickets.every((z) => z.status === 'void'), gf.json.tickets.map((z) => z.status));
  note('free order status after event cancel', gf.json.order.status);
  if (wo[0]) { const gw = await req('GET', `/orders/${wo[0].id}`, { token: w.token }); check('promoted pending order -> cancelled', gw.json.order.status === 'cancelled', gw.json.order.status); }
  const at = await req('GET', `/orgs/${org.id}/events/${e.id}/attendees?limit=100`, { token: a.token });
  check('every ticket of event void (incl. comp)', at.status === 200 && at.json.items.length === 7 && at.json.items.every((z) => z.status === 'void'), at.json.items?.map((z) => z.status));
  const L1 = (await req('GET', `/orgs/${org.id}/ledger?limit=100`, { token: a.token })).json;
  check('ledger gross +6000 (3+2 tickets x 1200)', L1.summary.gross_cents - L0.gross_cents === 6000, [L0, L1.summary]);
  check('ledger refunded +6000: 1200 manual + 4 x 1200 by cancel, each paid ticket once', L1.summary.refunded_cents - L0.refunded_cents === 6000, [L0, L1.summary]);
  check('net = gross - refunded', L1.summary.net_cents === L1.summary.gross_cents - L1.summary.refunded_cents);
  const re = L1.items.filter((z) => z.type === 'refund' && [o1.json.order.id, o2.json.order.id].includes(z.order_id));
  note('refund ledger entries after cancel (order, amount)', JSON.stringify(re.map((z) => [z.order_id === o1.json.order.id ? 'o1' : 'o2', z.amount_cents])));
  check('cancel wrote refund entries: o1 3600, o2 1200+1200', re.filter((z) => z.order_id === o1.json.order.id).reduce((x, z) => x + z.amount_cents, 0) === 3600 && re.filter((z) => z.order_id === o2.json.order.id).reduce((x, z) => x + z.amount_cents, 0) === 2400, re);
  check('no ledger entry for free/pending/comp', !L1.items.some((z) => [of.json.order.id, pend.json.order.id].includes(z.order_id)));
  expectErr('waitlist/me after cancel 404', await req('GET', `/events/${e.id}/ticket-types/${t.id}/waitlist/me`, { token: w.token }), 404, 'not_found');
  expectErr('order on cancelled event 404', await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]), 404, 'not_found');
  expectErr('pay cancelled-by-event order 409', await pay(c, pend.json.order.id), 409, 'invalid_order_state');
  expectErr('refund on cancelled event order 409', await req('POST', `/orgs/${org.id}/orders/${o1.json.order.id}/refunds`, { token: a.token, body: { ticket_ids: [p1.json.tickets[1].id] }, headers: { 'Idempotency-Key': uniq('k') } }), 409, 'invalid_order_state');
  const cin = await req('POST', `/orgs/${org.id}/events/${e.id}/check-in`, { token: a.token, body: { code: p1.json.tickets[1].code } });
  expectErr('check-in void ticket of cancelled event 409 ticket_void', cin, 409, 'ticket_void');
  const cin0 = await req('POST', `/orgs/${org.id}/events/${e.id}/check-in`, { token: a.token, body: { code: p1.json.tickets[0].code } });
  expectErr('previously checked-in, now void: 409 ticket_void', cin0, 409, 'ticket_void');
  const ex = await req('GET', `/orgs/${org.id}/events/${e.id}/attendees.csv`, { token: a.token });
  check('export still works on cancelled event, all void', ex.status === 200 && ex.text.split(/\r?\n/).filter((l) => l.includes(',void,')).length === 7, ex.text.slice(0, 300));
  const fimp2 = new FormData(); fimp2.append('file', new Blob([`email,name,ticket_type\ncomp2@example.com,Comp,Free\n`]), 'a.csv');
  const im2 = await req('POST', `/orgs/${org.id}/events/${e.id}/attendees/import`, { token: a.token, form: fimp2 });
  note('import into cancelled event', `${im2.status} ${im2.json?.error?.code || im2.text}`);
  const mt = await req('GET', '/me/tickets', { token: c.token });
  check('/me/tickets still lists void tickets', mt.json.items.filter((z) => z.event_id === e.id).length === 3 && mt.json.items.every((z) => z.event_id !== e.id || z.status === 'void'));

  // started event can be cancelled
  const pe = await mkEvent(a, org.id, { starts_at_local: '2026-12-01T10:00', ends_at_local: '2027-12-01T12:00' });
  await mkTT(a, org.id, pe.id); await publish(a, org.id, pe.id);
  const pc = await req('POST', `/orgs/${org.id}/events/${pe.id}/cancel`, { token: a.token });
  check('started event can be cancelled', pc.status === 200 && pc.json.event.status === 'cancelled', pc.text.slice(0, 100));
  // concurrent cancel
  const e3 = await mkEvent(a, org.id); const t3 = await mkTT(a, org.id, e3.id, { price_cents: 900, quantity: 5 }); await publish(a, org.id, e3.id);
  const o3 = await mkOrder(c, e3.id, [{ ticket_type_id: t3.id, quantity: 2 }]); await pay(c, o3.json.order.id);
  const Lb = (await req('GET', `/orgs/${org.id}/ledger`, { token: a.token })).json.summary;
  const cc = await Promise.all([0, 1, 2].map(() => req('POST', `/orgs/${org.id}/events/${e3.id}/cancel`, { token: a.token })));
  note('3 concurrent cancels', cc.map((r) => `${r.status}:${r.json?.error?.code || ''}`).join(' '));
  check('concurrent cancel: one 200, rest 409 event_cancelled', cc.filter((r) => r.status === 200).length === 1 && cc.filter((r) => r.status !== 200).every((r) => r.status === 409 && r.json.error.code === 'event_cancelled'));
  const La = (await req('GET', `/orgs/${org.id}/ledger`, { token: a.token })).json.summary;
  check('concurrent cancel refunded once (1800)', La.refunded_cents - Lb.refunded_cents === 1800, [Lb, La]);
}
summary();
