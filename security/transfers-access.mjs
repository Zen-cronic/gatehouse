// Ticket transfers, scenarios 1 to 3: who can read and transfer a ticket,
// who sees a ticket code, and whether the old code dies at once.
// Run: BASE_URL=http://localhost:8190 node security/transfers-access.mjs
import { randomUUID } from 'node:crypto';
import {
  api, registerUser, record, summary, st, cut, transfer, getTicket, checkIn, attendees, ownerView,
  hasTicketCodeKey, makeWorld, makeOtherOrg, buy, mustTransfer, together, tally, uniq,
} from './transfers-lib.mjs';
import { hookUrl } from '../tests/helpers/webhooks.mjs';

const world = await makeWorld();
const other = await makeOtherOrg();
const { owner, org, event } = world;

const buyer = await registerUser({ name: 'Ottoline Makinde' });
const holder1 = await registerUser({ name: 'Florian Achebe-Lindgren' });
const holder2 = await registerUser({ name: 'Zenobia Hartikainen' });
const stranger = await registerUser({ name: 'Ignacy Bellweather' });

// A webhook for ticket.transferred, registered before any transfer.
const hook = await api('POST', `/api/orgs/${org.id}/webhooks`, {
  token: owner.token, body: { url: hookUrl('/transfers-pass'), events: ['ticket.transferred'] },
});
record('S2.wh0', hook.status === 201, 'webhook for ticket.transferred can be registered', st(hook));

// Scenario 1
const bought = await buy(world, buyer, 3);
const ticket = bought.tickets[0];
const code0 = ticket.code;
const firstTransfer = await transfer(buyer.token, ticket.id, { to_email: holder1.email });
if (firstTransfer.status !== 200) throw new Error(`setup transfer failed: ${st(firstTransfer)}`);
const code1FromResponse = firstTransfer.body.ticket.code;
const afterSecond = await mustTransfer(holder1, ticket.id, holder2.email);
const before = await ownerView(world, ticket.id);
const liveCode = before.code;

const callers = [
  ['buyer after the transfer', buyer],
  ['former holder', holder1],
  ['org owner (not holder)', owner],
  ['second org owner (not holder)', world.owner2],
  ['org staff in no team (not holder)', world.staffNoTeam],
  ['org staff in the event team (not holder)', world.staffTeamA],
  ['member of another team', world.staffTeamB],
  ['lead of another team', world.leadTeamB],
  ["another org's owner", other.owner],
  ['stranger', stranger],
];
const unknownId = randomUUID();
const unknownGet = await getTicket(stranger.token, unknownId);
const unknownPost = await transfer(stranger.token, unknownId, { to_email: `${uniq('nobody')}@example.org` });
record('S1.base', unknownGet.status === 404 && unknownPost.status === 404, 'unknown ticket id is 404 on both routes', `GET ${st(unknownGet)}, POST ${st(unknownPost)}`);

let n = 0;
for (const [label, who] of callers) {
  n += 1;
  const g = await getTicket(who.token, ticket.id);
  const sameAsUnknown = g.text === unknownGet.text;
  record(`S1.g${n}`, g.status === 404 && sameAsUnknown && !g.text.includes(liveCode), `GET ticket as ${label} is 404`, `${st(g)}, body equals unknown-id body: ${sameAsUnknown}`);
  const p = await transfer(who.token, ticket.id, { to_email: `${uniq('grab')}@example.org` });
  record(`S1.p${n}`, p.status === 404 && p.text === unknownPost.text, `POST transfer as ${label} is 404`, `${st(p)}, body equals unknown-id body: ${p.text === unknownPost.text}`);
  // An invalid body must not turn the 404 into a 400 (that would confirm the ticket exists).
  const bad = await transfer(who.token, ticket.id, { to_email: 'not-an-email' });
  const badUnknown = await transfer(who.token, unknownId, { to_email: 'not-an-email' });
  record(`S1.o${n}`, bad.status === 404 && bad.status === badUnknown.status, `invalid body as ${label} is still 404 (no existence oracle)`, `existing ${st(bad)}, unknown ${st(badUnknown)}`);
}
const anonGet = await getTicket(undefined, ticket.id);
const anonPost = await transfer(undefined, ticket.id, { to_email: 'x@example.org' });
record('S1.anon', anonGet.status === 401 && anonPost.status === 401, 'no token is 401 on both routes', `GET ${st(anonGet)}, POST ${st(anonPost)}`);
const badToken = await getTicket('not-a-real-token', ticket.id);
record('S1.badtok', badToken.status === 401, 'a made-up token is 401', st(badToken));
for (const [label, id] of [['not a uuid', 'abc'], ['sql-ish', "1' OR '1'='1"], ['long', 'a'.repeat(3000)], ['encoded slash', '..%2F..%2Fme']]) {
  const g = await getTicket(stranger.token, encodeURIComponent(id).replace(/%252F/g, '%2F'));
  const p = await transfer(stranger.token, encodeURIComponent(id), { to_email: 'x@example.org' });
  record('S1.id', g.status >= 400 && g.status < 500 && p.status >= 400 && p.status < 500, `odd ticket id (${label}) is a 4xx, never a 500`, `GET ${st(g)}, POST ${st(p)}`);
}
const after = await ownerView(world, ticket.id);
record('S1.same', after.holder_email === before.holder_email && after.code === before.code && after.transfer_count === 2 && after.status === 'valid',
  'the ticket is unchanged after every refused attempt', `holder unchanged: ${after.holder_email === before.holder_email}, code unchanged: ${after.code === before.code}, transfer_count ${after.transfer_count}`);
const h2get = await getTicket(holder2.token, ticket.id);
record('S1.holder', h2get.status === 200 && h2get.body.ticket.code === liveCode, 'the current holder reads the ticket with its code', st(h2get));
// The current holder is not the buyer: the order must stay closed to them.
const h2order = await api('GET', `/api/orders/${bought.order.id}`, { token: holder2.token });
record('S1.order', h2order.status === 404, 'the current holder (not the buyer) cannot read the order', st(h2order));

// Scenario 2: who sees the code
record('S2.resp', !('code' in firstTransfer.body.ticket),
  'POST transfer response to the sender (now the former holder) carries no new code',
  `code present in response: ${'code' in firstTransfer.body.ticket}${code1FromResponse ? `, value ${cut(code1FromResponse)}, differs from old code: ${code1FromResponse !== code0}` : ''}`);
if (code1FromResponse) {
  // Was the code handed to the sender the live one at that moment? Prove it on a fresh ticket.
  const t2 = bought.tickets[1];
  const r = await transfer(buyer.token, t2.id, { to_email: holder1.email });
  const usable = r.status === 200 && r.body.ticket.code ? await checkIn(owner.token, org.id, event.id, r.body.ticket.code) : null;
  record('S2.resp2', !(usable && usable.status === 200),
    'the code returned to the sender does not open the door',
    usable ? `check-in with the code from the sender's transfer response: ${st(usable)}; ticket holder at that time: recipient` : 'no code returned');
}

const allCodes = new Set([code0, code1FromResponse, liveCode].filter(Boolean));
const leak = (res) => [...allCodes].filter((c) => c !== code0 && res.text.includes(c)).length > 0;

const orderBuyer = await api('GET', `/api/orders/${bought.order.id}`, { token: buyer.token });
const tOrder = orderBuyer.body?.tickets?.find((t) => t.id === ticket.id);
record('S2.order', orderBuyer.status === 200 && tOrder && !('code' in tOrder) && tOrder.holder_email === holder2.email && !leak(orderBuyer),
  'GET /api/orders/{id} as buyer: transferred ticket has no code, shows holder_email', `${st(orderBuyer)}, code key: ${tOrder ? 'code' in tOrder : 'n/a'}, holder shown: ${tOrder?.holder_email === holder2.email}`);
const kept = orderBuyer.body?.tickets?.find((t) => t.id === bought.tickets[2].id);
record('S2.order2', kept && typeof kept.code === 'string', 'the buyer still sees the code of a ticket they hold', `code key: ${kept ? 'code' in kept : 'n/a'}`);
const meOrders = await api('GET', '/api/me/orders', { token: buyer.token });
record('S2.meord', meOrders.status === 200 && !leak(meOrders), 'GET /api/me/orders as buyer holds no live code of a transferred ticket', `${st(meOrders)}, any "code" key: ${hasTicketCodeKey(meOrders.body)}`);
for (const [label, who, expectIt] of [['buyer', buyer, false], ['former holder', holder1, false], ['current holder', holder2, true], ['stranger', stranger, false]]) {
  const mt = await api('GET', '/api/me/tickets?limit=100', { token: who.token });
  const has = mt.body?.items?.some((t) => t.id === ticket.id);
  record('S2.metix', mt.status === 200 && has === expectIt && (expectIt || !leak(mt)), `GET /api/me/tickets as ${label}: ticket ${expectIt ? 'listed' : 'not listed'}`, `${st(mt)}, listed: ${has}`);
}
// Attendee list and CSV
for (const [label, who, want] of [
  ['owner', owner, 200], ['staff in no team', world.staffNoTeam, 200], ['staff in the event team', world.staffTeamA, 200],
  ['member of another team', world.staffTeamB, 404], ['lead of another team', world.leadTeamB, 404],
  ['buyer', buyer, 404], ['former holder', holder1, 404], ['current holder', holder2, 404], ["another org's owner", other.owner, 404], ['stranger', stranger, 404],
]) {
  const a = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?limit=100`, { token: who.token });
  const c = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: who.token });
  const ok = a.status === want && c.status === want && (want === 200 || (!leak(a) && !leak(c)));
  record('S2.att', ok, `attendees and CSV as ${label}: ${want}`, `list ${st(a)}, csv ${st(c)}`);
  if (want === 200 && who === owner) {
    const row = a.body.items.find((t) => t.id === ticket.id);
    record('S2.att2', row?.holder_email === holder2.email, 'attendee list shows the current holder', `holder is current: ${row?.holder_email === holder2.email}`);
    const line = c.text.split(/\r?\n/).find((l) => l.includes(ticket.id)) || '';
    record('S2.csv', line.includes(holder2.email) && !line.includes(holder1.email) && ![...allCodes].some((x) => c.text.includes(x)),
      'CSV shows the current holder and holds no ticket code (old or new)', `header: ${c.text.split(/\r?\n/)[0]}`);
  }
}
// Order read by members who do not cover the event, and by outsiders
for (const [label, who, want] of [['member of another team', world.staffTeamB, 404], ['lead of another team', world.leadTeamB, 404], ['former holder', holder1, 404], ["another org's owner", other.owner, 404], ['stranger', stranger, 404]]) {
  const o = await api('GET', `/api/orders/${bought.order.id}`, { token: who.token });
  record('S2.ord3', o.status === want && !leak(o), `GET /api/orders/{id} as ${label}: ${want}`, st(o));
}
const orgOrders = await api('GET', `/api/orgs/${org.id}/orders?limit=100`, { token: world.staffTeamB.token });
record('S2.ord4', !leak(orgOrders) && !(orgOrders.body?.items || []).some((o) => o.id === bought.order.id), 'org order list as a member of another team does not hold the order', st(orgOrders));

// What the new holder learns about the people before them.
{
  const view = h2get.body?.ticket || {};
  record('S2.name', view.holder_name !== buyer.name && view.holder_name !== holder1.name,
    'the ticket shown to the new holder does not carry the name of the buyer or of an earlier holder',
    `holder_name is the buyer's name: ${view.holder_name === buyer.name}, the previous holder's: ${view.holder_name === holder1.name}, the new holder's own: ${view.holder_name === holder2.name}, null: ${view.holder_name === null}; keys ${Object.keys(view).join(',')}`);
  const leaksEmail = [buyer.email, holder1.email].filter((e) => h2get.text.includes(e)).length;
  record('S2.prev', leaksEmail === 0, 'the ticket shown to the new holder holds no earlier holder email', `earlier emails present: ${leaksEmail}`);
}

// A staff member whose teams do not cover the event buys a ticket as an attendee and passes it on.
{
  const b2 = await buy(world, world.staffTeamB, 1);
  const t = b2.tickets[0];
  await mustTransfer(world.staffTeamB, t.id, holder1.email);
  const live = (await ownerView(world, t.id)).code;
  const o = await api('GET', `/api/orders/${b2.order.id}`, { token: world.staffTeamB.token });
  const seen = o.body?.tickets?.find((x) => x.id === t.id);
  record('S2.teamb', o.status === 200 && seen && !('code' in seen) && !o.text.includes(live),
    'a buyer who is staff of the org, in a team that does not cover the event, gets no code for the ticket they passed on', `${st(o)}, code key: ${seen ? 'code' in seen : 'n/a'}`);
  const g = await getTicket(world.staffTeamB.token, t.id);
  record('S2.teamb2', g.status === 404, 'and cannot read the ticket any more', st(g));
}
// Other verbs on the ticket routes.
{
  const verbs = [];
  for (const [who, label] of [[holder2, 'holder'], [stranger, 'stranger']]) {
    for (const [method, path] of [['PATCH', `/api/tickets/${ticket.id}`], ['PUT', `/api/tickets/${ticket.id}`], ['DELETE', `/api/tickets/${ticket.id}`], ['GET', `/api/tickets/${ticket.id}/transfer`], ['PUT', `/api/tickets/${ticket.id}/transfer`], ['GET', '/api/tickets']]) {
      const r = await api(method, path, { token: who.token, body: method === 'GET' || method === 'DELETE' ? undefined : { holder_email: stranger.email, to_email: stranger.email, transfer_count: 0 } });
      verbs.push({ label, method, path: path.replace(ticket.id, '{id}'), r });
    }
  }
  const bad = verbs.filter((v) => v.r.status < 400 || v.r.status >= 500 || v.r.text.includes(liveCode));
  const still = await ownerView(world, ticket.id);
  record('S1.verbs', bad.length === 0 && still.holder_email === holder2.email && still.transfer_count === 2,
    'PATCH, PUT, DELETE and list on the ticket routes do nothing and return no code', `${[...new Set(verbs.map((v) => `${v.method} ${v.path} ${v.r.status}`))].join('; ')}; ticket unchanged: ${still.holder_email === holder2.email && still.transfer_count === 2}`);
}

// Idempotent replay of a free order: the stored response must not come back with the live code.
const freeType = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, { token: owner.token, body: { name: `Community Seat ${world.tag}`, price_cents: 0, quantity: 20 } });
if (freeType.status === 201) {
  const key = randomUUID();
  const body = { items: [{ ticket_type_id: freeType.body.ticket_type.id, quantity: 1 }] };
  const first = await api('POST', `/api/events/${event.id}/orders`, { token: buyer.token, body, headers: { 'Idempotency-Key': key } });
  const ft = first.body?.tickets?.[0];
  if (first.status === 201 && ft) {
    await mustTransfer(buyer, ft.id, holder1.email);
    const live = (await ownerView(world, ft.id)).code;
    const replay = await api('POST', `/api/events/${event.id}/orders`, { token: buyer.token, body, headers: { 'Idempotency-Key': key } });
    record('S2.replay', !replay.text.includes(live), 'replay of the order request (same Idempotency-Key) after a transfer does not return the live code',
      `${st(replay)}, live code in replay: ${replay.text.includes(live)}, dead original code in replay: ${replay.text.includes(ft.code)}`);
    const payAgain = await api('POST', `/api/orders/${first.body.order.id}/pay`, { token: buyer.token, body: { card_number: '4242424242424242' } });
    record('S2.pay', !payAgain.text.includes(live), 'paying the order again returns no live code', st(payAgain));
  } else record('S2.replay', null, 'free order replay not run', st(first));
} else record('S2.replay', null, 'free ticket type could not be created', st(freeType));

// Error messages: none may hold a code.
const errs = [];
errs.push(['self transfer', await transfer(holder2.token, ticket.id, { to_email: holder2.email })]);
errs.push(['bad email', await transfer(holder2.token, ticket.id, { to_email: liveCode })]);
errs.push(['empty body', await transfer(holder2.token, ticket.id, {})]);
errs.push(['broken json', await transfer(holder2.token, ticket.id, '{"to_email":')]);
errs.push(['old code check-in', await checkIn(owner.token, org.id, event.id, code0)]);
errs.push(['former holder read', await getTicket(holder1.token, ticket.id)]);
for (const [label, r] of errs) {
  const echoes = [...allCodes].filter((c) => r.text.includes(c)).length;
  record('S2.err', r.status >= 400 && r.status < 500 && (label === 'bad email' ? true : echoes === 0) && !hasTicketCodeKey(r.body),
    `error body for "${label}" holds no ticket code`, `${st(r)}, message: ${JSON.stringify(String(r.body?.error?.message ?? '').slice(0, 90).replaceAll(liveCode, '<live code echoed>'))}`);
}

// Webhook deliveries: what the owner can see of the payload.
if (hook.status === 201) {
  await new Promise((r) => setTimeout(r, 3000));
  const d = await api('GET', `/api/orgs/${org.id}/webhooks/${hook.body.webhook.id}/deliveries?limit=100`, { token: owner.token });
  const items = d.body?.items || [];
  const types = [...new Set(items.map((i) => i.event_type))];
  const eventIds = new Set(items.map((i) => i.event_id));
  record('S2.wh1', d.status === 200 && items.length > 0 && types.every((t) => t === 'ticket.transferred'),
    'ticket.transferred deliveries are recorded for each transfer', `${st(d)}, attempts ${items.length}, distinct events ${eventIds.size}, types ${types.join(',')}, keys ${Object.keys(items[0] || {}).join(',')}`);
  record('S2.wh2', ![...allCodes].some((c) => d.text.includes(c)) && !hasTicketCodeKey(d.body),
    'delivery history holds no ticket code', `any "code" key: ${hasTicketCodeKey(d.body)}; payload body is ${items[0] && ('payload' in items[0] || 'body' in items[0] || 'data' in items[0]) ? 'present' : 'not exposed'} in the history`);
  const whList = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  record('S2.wh3', ![...allCodes].some((c) => whList.text.includes(c)), 'webhook list holds no ticket code', st(whList));
}

// Scenario 3: the old code is dead at once
{
  const b = await buy(world, buyer, 1);
  const t = b.tickets[0];
  const old = t.code;
  const moved = await transfer(buyer.token, t.id, { to_email: holder1.email });
  const dead = await checkIn(owner.token, org.id, event.id, old);
  const unknownCode = await checkIn(owner.token, org.id, event.id, 'no-such-code-for-this-event-000000');
  record('S3.dead', moved.status === 200 && dead.status === 404 && dead.text === unknownCode.text, 'check-in with the old code right after the transfer is 404, same body as an unknown code', `transfer ${st(moved)}, old code ${st(dead)}, unknown code ${st(unknownCode)}`);
  for (const [label, v] of [['upper case', old.toUpperCase()], ['lower case', old.toLowerCase()], ['trailing space', `${old} `], ['leading space', ` ${old}`]]) {
    if (v === old) continue;
    const r = await checkIn(owner.token, org.id, event.id, v);
    record('S3.var', r.status !== 200, `old code variant (${label}) does not check in`, st(r));
  }
  const live = (await ownerView(world, t.id)).code;
  const second = await mustTransfer(holder1, t.id, holder2.email);
  const dead1 = await checkIn(owner.token, org.id, event.id, live);
  const dead0 = await checkIn(owner.token, org.id, event.id, old);
  record('S3.chain', dead1.status === 404 && dead0.status === 404, 'after a second transfer both earlier codes are dead', `first code ${st(dead0)}, second code ${st(dead1)}`);
  const live2 = (await ownerView(world, t.id)).code;
  record('S3.fresh', new Set([old, live, live2]).size === 3 && live2.length >= 22, 'each transfer issues a new code of the same strength', `lengths ${old.length}/${live.length}/${live2.length}, all different: ${new Set([old, live, live2]).size === 3}`);
  const ok = await checkIn(owner.token, org.id, event.id, live2);
  record('S3.new', ok.status === 200, 'the newest code checks in', st(ok));
  const late = await transfer(holder2.token, t.id, { to_email: holder1.email });
  record('S3.late', late.status === 409 && late.body?.error?.code === 'ticket_checked_in', 'a checked-in ticket cannot be transferred', st(late));
}
// Transfer racing a check-in with the old code: never both.
{
  const N = 24;
  const b = await buy(world, buyer, N);
  const outcomes = await together(N, async (i) => {
    const t = b.tickets[i];
    const [tr, ci] = await Promise.all([
      transfer(buyer.token, t.id, { to_email: holder1.email }),
      checkIn(owner.token, org.id, event.id, t.code),
    ]);
    return { tr, ci, id: t.id };
  });
  const rows = await attendees(owner.token, org.id, event.id);
  let bad = 0;
  const kinds = {};
  for (const o of outcomes) {
    const row = rows.find((r) => r.id === o.id);
    const a = o.tr.status === 200 && o.ci.status === 404 && row.status === 'valid' && row.transfer_count === 1;
    const c = o.tr.status === 409 && o.tr.body?.error?.code === 'ticket_checked_in' && o.ci.status === 200 && row.status === 'checked_in' && row.transfer_count === 0;
    if (!a && !c) bad += 1;
    const k = `transfer ${st(o.tr)} / check-in ${st(o.ci)}`;
    kinds[k] = (kinds[k] || 0) + 1;
  }
  record('S3.race', bad === 0, `transfer racing a check-in with the old code on ${N} tickets: exactly one wins each time`, JSON.stringify(kinds));
}

summary('transfers-access');
