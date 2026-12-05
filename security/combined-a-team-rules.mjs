// Combined check (a): Addendum A team rules on every Addendum B route and
// field. Callers: a member of Music, staff of the sibling team Sports, staff
// in no team, the lead of Sports, a former lead of Music (now only a member
// of Sports), with the owner and the lead of Music as controls, and org B's
// owner. Routes: promo list, create and edit; event detail (fees, tax rate);
// attendees and CSV; order detail; refunds; check-in; ticket type create;
// ledger with fees and tax; webhooks and their deliveries; the org's event
// and order lists. Pass: 404 for what the caller cannot see, 403 where they
// see the event but may not act, and no id, promo code or ticket code of an
// event outside their teams in any answer, list, export or webhook delivery;
// a lead's ledger summary covers exactly their events' fees and tax.
//
//   node security/combined-a-team-rules.mjs     # BASE_URL defaults to http://localhost:8187
//
// Needs WEBHOOK_ALLOWED_HOSTS=host.docker.internal on the stack.

import { api, buildWorld, markersOf, must, reporter, seatsBuilt, sleep, st, walk } from './combined-lib.mjs';

const r = reporter('combined (a) team rules on Addendum B');
const w = await buildWorld({ hooks: true });
const { users: U, events: E, orgA, orgB } = w;
const A = `/api/orgs/${orgA.id}`;

const SEES = {
  owner: ['music', 'sports', 'none'],
  leadMusic: ['music', 'none'],
  memberMusic: ['music', 'none'],
  staffSports: ['sports', 'none'],
  leadSports: ['sports', 'none'],
  staffNoTeam: ['music', 'sports', 'none'],
  formerLead: ['sports', 'none'],
  ownerB: [],
};
const LEADS = { owner: ['music', 'sports', 'none'], leadMusic: ['music'], leadSports: ['sports'] };
const evKeys = ['music', 'sports', 'none'];
const forbiddenFor = (who) => [
  ...evKeys.filter((k) => !SEES[who].includes(k)).flatMap((k) => markersOf(E[k])),
  ...(who === 'ownerB' ? [] : markersOf(E.b)),
];
const leaks = (res, who) => forbiddenFor(who).filter((m) => res.text.includes(m)).length;

let checked = 0;
function expectAnswer(who, label, res, want) {
  checked += 1;
  const n = leaks(res, who);
  return r.ok('a', res.status === want && n === 0, `${who} ${label} -> ${st(res)} (want ${want}), ${n} foreign markers`);
}

for (const who of Object.keys(SEES)) {
  const tok = U[who].token;
  for (const k of evKeys) {
    const ev = E[k];
    const sees = SEES[who].includes(k);
    const base = `${A}/events/${ev.event.id}`;
    const v = (ok) => (sees ? ok : 404);
    expectAnswer(who, `${k} event detail`, await api('GET', base, { token: tok }), v(200));
    expectAnswer(who, `${k} promo list`, await api('GET', `${base}/promo-codes`, { token: tok }), v(200));
    expectAnswer(who, `${k} promo create (empty body)`, await api('POST', `${base}/promo-codes`, { token: tok, body: {} }), v(400));
    expectAnswer(who, `${k} promo edit (field that cannot change)`, await api('PATCH', `${base}/promo-codes/${ev.promo.id}`, { token: tok, body: { code: 'NEWCODE1' } }), v(400));
    expectAnswer(who, `${k} attendees`, await api('GET', `${base}/attendees`, { token: tok }), v(200));
    expectAnswer(who, `${k} attendees.csv`, await api('GET', `${base}/attendees.csv`, { token: tok }), v(200));
    expectAnswer(who, `${k} check-in (empty body)`, await api('POST', `${base}/check-in`, { token: tok, body: {} }), v(400));
    expectAnswer(who, `${k} ticket type create (no fields)`, await api('POST', `${base}/ticket-types`, { token: tok, body: {} }), v(400));
    expectAnswer(who, `${k} event edit fee-bearing tax rate out of range`, await api('PATCH', base, { token: tok, body: { tax_rate_bps: 99999 } }), v(400));
    expectAnswer(who, `${k} order detail`, await api('GET', `/api/orders/${ev.order.id}`, { token: tok }), v(200));
    const refundWant = !sees ? 404 : (LEADS[who] ?? []).includes(k) ? 400 : 403;
    expectAnswer(who, `${k} refund (empty ticket list)`, await api('POST', `${A}/orders/${ev.order.id}/refunds`, { token: tok, headers: { 'idempotency-key': `a-${who}-${k}` }, body: { ticket_ids: [] } }), refundWant);
  }
  // Org B's event through B's path and A's path.
  const bBase = `/api/orgs/${orgB.id}/events/${E.b.event.id}`;
  const wantB = who === 'ownerB' ? 200 : 404;
  expectAnswer(who, 'org B promo list', await api('GET', `${bBase}/promo-codes`, { token: tok }), wantB);
  expectAnswer(who, 'org B promo via org A path', await api('GET', `${A}/events/${E.b.event.id}/promo-codes`, { token: tok }), 404);
  expectAnswer(who, 'org B promo id under org A event', await api('PATCH', `${A}/events/${E.music.event.id}/promo-codes/${E.b.promo.id}`, { token: tok, body: { active: true } }), 404);

  // Lists: the org's events and orders hold exactly the visible events.
  const evList = await walk(tok, `${A}/events`);
  const ordList = await walk(tok, `${A}/orders`);
  if (who === 'ownerB') {
    r.ok('a', evList.status === 404 && ordList.status === 404, `ownerB org A lists -> ${evList.status}, ${ordList.status} (want 404)`);
  } else {
    const evIds = new Set(evList.items.map((x) => x.id));
    const ordIds = new Set(ordList.items.map((x) => x.id));
    const okEv = evKeys.every((k) => evIds.has(E[k].event.id) === SEES[who].includes(k));
    const okOrd = evKeys.every((k) => ordIds.has(E[k].order.id) === SEES[who].includes(k));
    const n = evList.pages.concat(ordList.pages).reduce((s, p) => s + leaks(p, who), 0);
    r.ok('a', okEv && okOrd && n === 0, `${who} org event and order lists hold exactly ${SEES[who].join(', ')} (${n} foreign markers)`);
  }
  checked += 2;

  // Ledger with fees and tax.
  const led = await walk(tok, `${A}/ledger`);
  checked += 1;
  if (who === 'ownerB') r.ok('a', led.status === 404, `ownerB org A ledger -> ${led.status} (want 404)`);
  else if (!LEADS[who]) r.ok('a', led.status === 403, `${who} ledger -> ${led.status} (want 403)`);
  else {
    const mine = LEADS[who].map((k) => E[k]);
    const allowedOrders = new Set(mine.map((ev) => ev.order.id));
    const outside = led.items.filter((x) => !allowedOrders.has(x.order_id)).length;
    const sum = led.body.summary;
    let fees = 0; let tax = 0; let gross = 0; let refunded = 0;
    for (const ev of mine) {
      fees += ev.order.fees_cents;
      const refundedTicket = ev.tickets[0];
      tax += ev.order.tax_cents - refundedTicket.tax_cents;
      gross += ev.order.total_cents;
      refunded += refundedTicket.price_paid_cents + refundedTicket.tax_cents;
    }
    const n = led.pages.reduce((s, p) => s + leaks(p, who), 0);
    r.ok('a', led.status === 200 && outside === 0 && n === 0
      && sum.gross_cents === gross && sum.refunded_cents === refunded && sum.net_cents === gross - refunded
      && sum.fees_cents === fees && sum.tax_cents === tax,
      `${who} ledger: ${led.items.length} entries, ${outside} outside their events, summary gross ${sum?.gross_cents}/${gross} refunded ${sum?.refunded_cents}/${refunded} fees ${sum?.fees_cents}/${fees} tax ${sum?.tax_cents}/${tax}`);
  }

  // Webhooks: a lead lists only their own; others 403.
  const hooks = await api('GET', `${A}/webhooks`, { token: tok });
  checked += 1;
  if (who === 'owner') r.ok('a', hooks.status === 200 && hooks.body.items.length >= 4, `owner webhook list -> ${st(hooks)}, ${hooks.body?.items?.length} hooks`);
  else if (who === 'ownerB') r.ok('a', hooks.status === 404, `ownerB org A webhooks -> ${st(hooks)} (want 404)`);
  else if (LEADS[who]) {
    const ids = hooks.body?.items?.map((h) => h.id) ?? [];
    r.ok('a', hooks.status === 200 && ids.length === 1 && ids[0] === w.hookIds[who], `${who} webhook list holds only their own (${ids.length})`);
  } else if (who === 'formerLead') {
    const ids = hooks.body?.items?.map((h) => h.id) ?? [];
    r.ok('a', hooks.status === 403 || (hooks.status === 200 && ids.every((id) => id === w.hookIds.formerLead)), `formerLead webhook list -> ${st(hooks)}, ${ids.length} hooks, none of anyone else`);
  } else r.ok('a', hooks.status === 403, `${who} webhook list -> ${st(hooks)} (want 403)`);
}

// Webhook deliveries: wait for the queue, then check every payload.
await sleep(4000);
const byHook = {};
for (const h of w.rx.hits) {
  const who = h.path.slice(1);
  (byHook[who] ??= []).push(h);
}
const allCodes = Object.values(E).flatMap((ev) => [...ev.codes, ev.newCode]);
const scope = {
  owner: ['music', 'sports', 'none'],
  leadMusic: ['music'],
  leadSports: ['sports'],
  formerLead: [],
  ownerB: ['b'],
};
for (const [who, keys] of Object.entries(scope)) {
  const hits = byHook[who] ?? [];
  const evIds = new Set(hits.map((h) => {
    try { const d = JSON.parse(h.raw).data; return d.order?.event_id ?? d.ticket?.event_id ?? d.event?.id ?? d.refund?.event_id ?? null; } catch { return 'unparsed'; }
  }));
  const want = new Set(keys.map((k) => E[k].event.id));
  const outside = [...evIds].filter((id) => id && !want.has(id)).length;
  const codes = hits.filter((h) => allCodes.some((c) => h.raw.includes(c))).length;
  const types = [...new Set(hits.map((h) => { try { return JSON.parse(h.raw).type; } catch { return '?'; } }))].sort();
  const foreign = hits.reduce((n, h) => n + forbiddenFor(who === 'formerLead' ? 'staffSports' : who === 'leadMusic' ? 'leadMusic' : who === 'leadSports' ? 'leadSports' : who).filter((m) => h.raw.includes(m)).length, 0);
  const enough = keys.length === 0 ? hits.length === 0 : hits.length >= keys.length * 4;
  checked += 1;
  r.ok('a', outside === 0 && codes === 0 && enough && (who !== 'formerLead' || hits.length === 0) && (who === 'owner' || who === 'ownerB' || foreign === 0),
    `${who} webhook received ${hits.length} deliveries (${types.join(', ')}), ${outside} of events outside their scope, ${codes} carrying a ticket code`);
}
const transferred = (byHook.owner ?? []).filter((h) => h.raw.includes('"ticket.transferred"'));
r.ok('a', transferred.length === 3 && transferred.every((h) => { const d = JSON.parse(h.raw).data; return d.from_email && d.to_email && !('code' in d.ticket); }),
  `owner received 3 ticket.transferred deliveries with from_email and to_email and no code (${transferred.length})`);
for (const who of ['leadMusic', 'leadSports', 'formerLead']) {
  const res = await walk(U[who].token, `${A}/webhooks/${w.hookIds.owner}/deliveries`);
  r.ok('a', res.status === 404 || res.status === 403, `${who} reads the owner's webhook deliveries -> ${res.status} (want 404 or 403)`);
}
await w.rx.close();

// Reserved seats, when they are on this stack.
const seats = await seatsBuilt(U.owner.token, orgA.id, E.music.event.id);
if (!seats.built) r.notrun('a', `seated ticket types and the seat map: not built on this stack (probe answered ${st(seats.res)})`);
else {
  for (const who of Object.keys(SEES)) {
    for (const k of evKeys) {
      const sees = SEES[who].includes(k);
      const res = await api('POST', `${A}/events/${E[k].event.id}/ticket-types`, { token: U[who].token, body: { name: 'Box', price_cents: 500, seats: ['B1', 'b1'] } });
      expectAnswer(who, `${k} seated ticket type with a duplicate label`, res, sees ? 400 : 404);
    }
  }
}
console.log(`\n${checked} assertions over ${Object.keys(SEES).length} callers`);
r.done();
