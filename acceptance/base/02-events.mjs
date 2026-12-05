// Base spec: events and ticket types: create, publish, time zones and DST, public routes.
// Checks each sentence of that section against the running API.
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq, isZ } from './lib.mjs';

const a = await mkUser('Owner A');
const b = await mkUser('Staff B');
const c = await mkUser('Outsider C');
const org = await mkOrg(a);
await req('POST', `/orgs/${org.id}/members`, { token: a.token, body: { email: b.email, role: 'staff' } });
const o2owner = await mkUser('Owner 2');
const org2 = await mkOrg(o2owner);
const E = `/orgs/${org.id}/events`;
const base = { title: 'Launch', description: 'A party', timezone: 'America/Toronto', starts_at_local: '2027-06-10T10:00', ends_at_local: '2027-06-10T12:00' };

sec('Events: create');
const cr = await req('POST', E, { token: a.token, body: base });
const ev = cr.json?.event || {};
check('create 201 {event} draft', cr.status === 201 && ev.id && ev.status === 'draft', cr.text);
note('event keys', Object.keys(ev).join(','));
check('event echoes title/description/timezone', ev.title === 'Launch' && ev.description === 'A party' && ev.timezone === 'America/Toronto', ev);
check('event has local times as sent', ev.starts_at_local === '2027-06-10T10:00' && ev.ends_at_local === '2027-06-10T12:00', [ev.starts_at_local, ev.ends_at_local]);
check('event starts_at/ends_at UTC Z correct', isZ(ev.starts_at) && isZ(ev.ends_at) && Date.parse(ev.starts_at) === Date.parse('2027-06-10T14:00:00Z') && Date.parse(ev.ends_at) === Date.parse('2027-06-10T16:00:00Z'), [ev.starts_at, ev.ends_at]);
check('event cover_url null', 'cover_url' in ev && ev.cover_url === null, ev.cover_url);
note('event org ref', JSON.stringify({ org_id: ev.org_id, org: ev.org }));
const st = await req('POST', E, { token: b.token, body: base });
check('staff can create event', st.status === 201, st.text);
expectErr('outsider create 404', await req('POST', E, { token: c.token, body: base }), 404, 'not_found');
expectErr('outsider create invalid body: 404 before 400', await req('POST', E, { token: c.token, body: {} }), 404, 'not_found');
expectErr('no auth create 401', await req('POST', E, { body: base }), 401, 'unauthenticated');
expectErr('unknown tz 400 validation_error', await req('POST', E, { token: a.token, body: { ...base, timezone: 'Mars/Olympus' } }), 400, 'validation_error');
note('tz "EST"/"UTC"/lowercase', [
  (await req('POST', E, { token: a.token, body: { ...base, timezone: 'UTC' } })).status,
  (await req('POST', E, { token: a.token, body: { ...base, timezone: 'EST' } })).status,
  (await req('POST', E, { token: a.token, body: { ...base, timezone: 'america/toronto' } })).status,
  (await req('POST', E, { token: a.token, body: { ...base, timezone: '-05:00' } })).status,
].join(','));
expectErr('DST gap 400 invalid_local_time (start)', await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-03-14T02:30', ends_at_local: '2027-03-14T05:00' } }), 400, 'invalid_local_time');
expectErr('DST gap 400 invalid_local_time (end)', await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-03-14T01:00', ends_at_local: '2027-03-14T02:00' } }), 400, 'invalid_local_time');
const edge = await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-03-14T01:59', ends_at_local: '2027-03-14T03:00' } });
check('DST edges 01:59 and 03:00 valid; 1 min apart in UTC', edge.status === 201 && Date.parse(edge.json.event.starts_at) === Date.parse('2027-03-14T06:59:00Z') && Date.parse(edge.json.event.ends_at) === Date.parse('2027-03-14T07:00:00Z'), edge.text);
const fb = await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-11-07T01:30', ends_at_local: '2027-11-07T03:00' } });
check('fall back resolves to earlier occurrence (05:30Z)', fb.status === 201 && Date.parse(fb.json.event.starts_at) === Date.parse('2027-11-07T05:30:00Z'), fb.text);
check('fall back end 03:00 EST = 08:00Z', fb.status === 201 && Date.parse(fb.json.event.ends_at) === Date.parse('2027-11-07T08:00:00Z'), fb.text);
const fb2 = await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-11-07T01:10', ends_at_local: '2027-11-07T01:50' } });
check('both in ambiguous hour: both earlier occurrence', fb2.status === 201 && Date.parse(fb2.json.event.starts_at) === Date.parse('2027-11-07T05:10:00Z') && Date.parse(fb2.json.event.ends_at) === Date.parse('2027-11-07T05:50:00Z'), fb2.text);
const lon = await req('POST', E, { token: a.token, body: { ...base, timezone: 'Europe/London', starts_at_local: '2027-03-28T01:30', ends_at_local: '2027-03-28T05:00' } });
expectErr('London DST gap invalid_local_time', lon, 400, 'invalid_local_time');
const lh = await req('POST', E, { token: a.token, body: { ...base, timezone: 'Australia/Lord_Howe', starts_at_local: '2027-10-03T02:15', ends_at_local: '2027-10-03T05:00' } });
expectErr('Lord Howe 30-min gap invalid_local_time', lh, 400, 'invalid_local_time');
const kol = await req('POST', E, { token: a.token, body: { ...base, timezone: 'Asia/Kolkata', starts_at_local: '2027-06-10T10:00', ends_at_local: '2027-06-10T12:00' } });
check('Kolkata +5:30 conversion', kol.status === 201 && Date.parse(kol.json.event.starts_at) === Date.parse('2027-06-10T04:30:00Z'), kol.text);
expectErr('ends before starts 400', await req('POST', E, { token: a.token, body: { ...base, ends_at_local: '2027-06-10T09:00' } }), 400, 'validation_error');
expectErr('ends equal starts 400', await req('POST', E, { token: a.token, body: { ...base, ends_at_local: '2027-06-10T10:00' } }), 400, 'validation_error');
expectErr('missing title 400', await req('POST', E, { token: a.token, body: { ...base, title: undefined } }), 400, 'validation_error');
expectErr('missing timezone 400', await req('POST', E, { token: a.token, body: { ...base, timezone: undefined } }), 400, 'validation_error');
expectErr('missing starts_at_local 400', await req('POST', E, { token: a.token, body: { ...base, starts_at_local: undefined } }), 400, 'validation_error');
expectErr('local time with Z 400', await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-06-10T10:00Z' } }), 400, 'validation_error');
expectErr('local time with offset 400', await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-06-10T10:00-04:00' } }), 400, 'validation_error');
expectErr('local time garbage 400', await req('POST', E, { token: a.token, body: { ...base, starts_at_local: 'tomorrow' } }), 400, 'validation_error');
expectErr('local time impossible date 400', await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-02-30T10:00' } }), 400, 'validation_error');
expectErr('local time 25:00 400', await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-06-10T25:00' } }), 400, 'validation_error');
const secs = await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2027-06-10T10:00:00', ends_at_local: '2027-06-10T12:00:00' } });
note('local time with seconds', `${secs.status} ${secs.json?.event?.starts_at_local || secs.json?.error?.code}`);
const noDesc = await req('POST', E, { token: a.token, body: { ...base, description: undefined } });
note('missing description', `${noDesc.status} ${noDesc.json?.error?.code || JSON.stringify(noDesc.json?.event?.description)}`);
const emptyDesc = await req('POST', E, { token: a.token, body: { ...base, description: '' } });
note('empty description', `${emptyDesc.status}`);
const past = await req('POST', E, { token: a.token, body: { ...base, starts_at_local: '2020-01-01T10:00', ends_at_local: '2020-01-01T12:00' } });
note('event in the past create', past.status);
expectErr('title wrong type 400', await req('POST', E, { token: a.token, body: { ...base, title: 123 } }), 400, 'validation_error');
expectErr('empty title 400', await req('POST', E, { token: a.token, body: { ...base, title: '' } }), 400, 'validation_error');
const xf = await req('POST', E, { token: a.token, body: { ...base, status: 'published', foo: 1 } });
note('event unexpected fields (status)', `${xf.status} ${xf.json?.event?.status || xf.json?.error?.code}`);
check('cannot create as published via body', xf.status !== 201 || xf.json.event.status === 'draft');
const gapAndOrder = await req('POST', E, { token: a.token, body: { ...base, timezone: 'Nope/Zone', starts_at_local: '2027-03-14T02:30' } });
note('unknown tz + gap time code', gapAndOrder.json?.error?.code);

sec('Events: read');
const g = await req('GET', `${E}/${ev.id}`, { token: a.token });
check('GET event {event, ticket_types}', g.status === 200 && g.json?.event?.id === ev.id && Array.isArray(g.json.ticket_types) && g.json.ticket_types.length === 0, g.text);
check('staff can GET draft', (await req('GET', `${E}/${ev.id}`, { token: b.token })).status === 200);
expectErr('outsider GET event 404', await req('GET', `${E}/${ev.id}`, { token: c.token }), 404, 'not_found');
expectErr('GET event via wrong org path 404', await req('GET', `/orgs/${org2.id}/events/${ev.id}`, { token: o2owner.token }), 404, 'not_found');
expectErr('GET unknown event 404', await req('GET', `${E}/nope`, { token: a.token }), 404, 'not_found');
expectErr('GET event no auth 401', await req('GET', `${E}/${ev.id}`), 401, 'unauthenticated');
const li = await req('GET', E, { token: a.token });
check('org event list paginated, oldest first, drafts included', li.status === 200 && li.json.items[0].id === ev.id && li.json.items.length > 5 && 'next_cursor' in li.json, li.text.slice(0, 200));
expectErr('outsider list events 404', await req('GET', E, { token: c.token }), 404, 'not_found');
expectErr('public GET draft 404', await req('GET', `/events/${ev.id}`), 404, 'not_found');
expectErr('public GET draft as owner still 404', await req('GET', `/events/${ev.id}`, { token: a.token }), 404, 'not_found');

sec('Events: patch');
const p1 = await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { title: 'Renamed' } });
check('PATCH title only changes title', p1.status === 200 && p1.json.event.title === 'Renamed' && p1.json.event.description === 'A party' && p1.json.event.starts_at === ev.starts_at, p1.text);
const p2 = await req('PATCH', `${E}/${ev.id}`, { token: b.token, body: { timezone: 'America/Vancouver' } });
check('PATCH timezone recomputes UTC, keeps local', p2.status === 200 && p2.json.event.starts_at_local === '2027-06-10T10:00' && Date.parse(p2.json.event.starts_at) === Date.parse('2027-06-10T17:00:00Z'), p2.text);
const p3 = await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { starts_at_local: '2027-06-10T11:00' } });
check('PATCH starts only', p3.status === 200 && Date.parse(p3.json.event.starts_at) === Date.parse('2027-06-10T18:00:00Z') && p3.json.event.ends_at_local === '2027-06-10T12:00', p3.text);
expectErr('PATCH start after existing end 400', await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { starts_at_local: '2027-06-10T13:00' } }), 400, 'validation_error');
expectErr('PATCH gap time 400 invalid_local_time', await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { starts_at_local: '2027-03-14T02:30' } }), 400, 'invalid_local_time');
expectErr('PATCH unknown tz 400', await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { timezone: 'X/Y' } }), 400, 'validation_error');
expectErr('PATCH title null 400', await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { title: null } }), 400, 'validation_error');
const pe = await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: {} });
note('PATCH empty body', pe.status);
const ps = await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { status: 'published' } });
note('PATCH status field', `${ps.status} ${ps.json?.event?.status || ps.json?.error?.code}`);
check('PATCH cannot publish via status', ps.status !== 200 || ps.json.event.status === 'draft');
expectErr('outsider PATCH 404', await req('PATCH', `${E}/${ev.id}`, { token: c.token, body: { title: 'x' } }), 404, 'not_found');
expectErr('PATCH no auth 401', await req('PATCH', `${E}/${ev.id}`, { body: { title: 'x' } }), 401, 'unauthenticated');
// tz change making local time invalid
const tzev = await mkEvent(a, org.id, { timezone: 'America/Phoenix', starts_at_local: '2027-03-14T02:30', ends_at_local: '2027-03-14T05:00' });
expectErr('PATCH tz making stored local time nonexistent 400 invalid_local_time', await req('PATCH', `${E}/${tzev.id}`, { token: a.token, body: { timezone: 'America/Toronto' } }), 400, 'invalid_local_time');

sec('Ticket types');
const T = `${E}/${ev.id}/ticket-types`;
expectErr('publish with no ticket types 409', await req('POST', `${E}/${ev.id}/publish`, { token: a.token }), 409, 'no_ticket_types');
const t1 = await req('POST', T, { token: a.token, body: { name: 'GA', price_cents: 2500, quantity: 5 } });
const tt = t1.json?.ticket_type || {};
check('create tt 201 {ticket_type}', t1.status === 201 && tt.id && tt.name === 'GA' && tt.price_cents === 2500 && tt.quantity === 5, t1.text);
note('tt keys', Object.keys(tt).join(','));
check('max_per_order defaults 10', tt.max_per_order === 10, tt.max_per_order);
check('remaining = quantity initially', tt.remaining === 5, tt.remaining);
check('sales_start/sales_end null when omitted', tt.sales_start === null && tt.sales_end === null, [tt.sales_start, tt.sales_end]);
const t2 = await req('POST', T, { token: b.token, body: { name: 'VIP', price_cents: 0, quantity: 1, max_per_order: 1, sales_start: '2026-01-01T00:00:00Z', sales_end: '2027-06-01T00:00:00Z' } });
check('staff create tt with all fields', t2.status === 201 && isZ(t2.json.ticket_type.sales_start) && isZ(t2.json.ticket_type.sales_end) && t2.json.ticket_type.max_per_order === 1 && t2.json.ticket_type.price_cents === 0, t2.text);
const bad = [
  ['price -1', { price_cents: -1 }], ['price 100000001', { price_cents: 100000001 }], ['price 1.5', { price_cents: 1.5 }], ['price "100"', { price_cents: '100' }], ['price null', { price_cents: null }],
  ['quantity 0', { quantity: 0 }], ['quantity 1000001', { quantity: 1000001 }], ['quantity 2.5', { quantity: 2.5 }], ['quantity -1', { quantity: -1 }],
  ['max_per_order 0', { max_per_order: 0 }], ['max_per_order 1001', { max_per_order: 1001 }], ['max_per_order "5"', { max_per_order: '5' }],
  ['name missing', { name: undefined }], ['name empty', { name: '' }], ['name number', { name: 5 }],
  ['sales_start garbage', { sales_start: 'soon' }], ['sales_end number', { sales_end: 12345 }],
];
for (const [label, over] of bad) expectErr(`tt invalid: ${label} 400`, await req('POST', T, { token: a.token, body: { name: 'X', price_cents: 100, quantity: 5, ...over } }), 400, 'validation_error');
expectErr('tt missing price 400', await req('POST', T, { token: a.token, body: { name: 'X', quantity: 5 } }), 400, 'validation_error');
expectErr('tt missing quantity 400', await req('POST', T, { token: a.token, body: { name: 'X', price_cents: 5 } }), 400, 'validation_error');
const okb = await req('POST', T, { token: a.token, body: { name: 'Max', price_cents: 100000000, quantity: 1000000, max_per_order: 1000 } });
check('tt upper bounds accepted', okb.status === 201, okb.text);
const okmin = await req('POST', T, { token: a.token, body: { name: 'Min', price_cents: 0, quantity: 1, max_per_order: 1 } });
check('tt lower bounds accepted', okmin.status === 201, okmin.text);
const offs = await req('POST', T, { token: a.token, body: { name: 'Off', price_cents: 1, quantity: 1, sales_start: '2027-01-01T05:00:00-05:00' } });
note('sales_start with offset', `${offs.status} ${offs.json?.ticket_type?.sales_start || offs.json?.error?.code}`);
const noz = await req('POST', T, { token: a.token, body: { name: 'NoZ', price_cents: 1, quantity: 1, sales_start: '2027-01-01T05:00:00' } });
note('sales_start without Z', `${noz.status} ${noz.json?.ticket_type?.sales_start || noz.json?.error?.code}`);
const ms = await req('POST', T, { token: a.token, body: { name: 'Ms', price_cents: 1, quantity: 1, sales_start: '2027-01-01T05:00:00.000Z' } });
check('sales_start with millis accepted', ms.status === 201, ms.text);
const inv = await req('POST', T, { token: a.token, body: { name: 'Inv', price_cents: 1, quantity: 1, sales_start: '2027-02-01T00:00:00Z', sales_end: '2027-01-01T00:00:00Z' } });
note('sales_end before sales_start', `${inv.status} ${inv.json?.error?.code || ''}`);
const nulls = await req('POST', T, { token: a.token, body: { name: 'Nulls', price_cents: 1, quantity: 1, sales_start: null, sales_end: null, max_per_order: null } });
note('explicit nulls for optional fields', `${nulls.status} ${nulls.json?.error?.code || JSON.stringify(nulls.json?.ticket_type?.max_per_order)}`);
const dupName = await req('POST', T, { token: a.token, body: { name: 'GA', price_cents: 1, quantity: 1 } });
note('duplicate tt name in event', `${dupName.status} ${dupName.json?.error?.code || ''}`);
const mpoGtQ = await req('POST', T, { token: a.token, body: { name: 'mpo', price_cents: 1, quantity: 2, max_per_order: 50 } });
note('max_per_order > quantity', mpoGtQ.status);
expectErr('outsider create tt 404', await req('POST', T, { token: c.token, body: { name: 'X', price_cents: 1, quantity: 1 } }), 404, 'not_found');
expectErr('create tt unknown event 404', await req('POST', `${E}/nope/ticket-types`, { token: a.token, body: { name: 'X', price_cents: 1, quantity: 1 } }), 404, 'not_found');
expectErr('create tt no auth 401', await req('POST', T, { body: { name: 'X', price_cents: 1, quantity: 1 } }), 401, 'unauthenticated');

const pt = await req('PATCH', `${T}/${tt.id}`, { token: b.token, body: { price_cents: 3000 } });
check('PATCH tt changes only sent field', pt.status === 200 && pt.json.ticket_type.price_cents === 3000 && pt.json.ticket_type.name === 'GA' && pt.json.ticket_type.quantity === 5 && pt.json.ticket_type.max_per_order === 10, pt.text);
check('PATCH tt response has remaining', pt.json?.ticket_type?.remaining === 5);
expectErr('PATCH tt invalid 400', await req('PATCH', `${T}/${tt.id}`, { token: a.token, body: { quantity: 0 } }), 400, 'validation_error');
expectErr('PATCH tt unknown 404', await req('PATCH', `${T}/nope`, { token: a.token, body: { quantity: 3 } }), 404, 'not_found');
expectErr('PATCH tt outsider 404', await req('PATCH', `${T}/${tt.id}`, { token: c.token, body: { quantity: 3 } }), 404, 'not_found');
const otherEv = await mkEvent(a, org.id);
expectErr('PATCH tt through another event 404', await req('PATCH', `${E}/${otherEv.id}/ticket-types/${tt.id}`, { token: a.token, body: { quantity: 3 } }), 404, 'not_found');
const psn = await req('PATCH', `${T}/${t2.json.ticket_type.id}`, { token: a.token, body: { sales_end: null } });
note('PATCH sales_end null (clear)', `${psn.status} ${JSON.stringify(psn.json?.ticket_type?.sales_end ?? psn.json?.error?.code)}`);
const gd = await req('GET', `${E}/${ev.id}`, { token: a.token });
check('org event detail lists ticket types oldest first with remaining', gd.json.ticket_types[0]?.id === tt.id && gd.json.ticket_types.every((x) => typeof x.remaining === 'number'), gd.text.slice(0, 300));

sec('Events: publish/cancel');
const pub = await req('POST', `${E}/${ev.id}/publish`, { token: b.token });
check('staff publish 200 {event} published', pub.status === 200 && pub.json.event.status === 'published', pub.text);
const pub2 = await req('POST', `${E}/${ev.id}/publish`, { token: a.token });
check('publish again 200 unchanged', pub2.status === 200 && pub2.json.event.status === 'published', pub2.text);
expectErr('outsider publish 404', await req('POST', `${E}/${ev.id}/publish`, { token: c.token }), 404, 'not_found');
const pg = await req('GET', `/events/${ev.id}`);
check('public GET published {event, ticket_types}', pg.status === 200 && pg.json.event.id === ev.id && pg.json.ticket_types.length >= 2 && typeof pg.json.ticket_types[0].remaining === 'number', pg.text.slice(0, 200));
note('public event keys', Object.keys(pg.json.event).join(','));
const pl = await req('GET', `/events?org=${org.slug}`);
check('public list ?org=slug only published of org', pl.status === 200 && pl.json.items.length === 1 && pl.json.items[0].id === ev.id && pl.json.next_cursor === null, pl.text.slice(0, 300));
const plu = await req('GET', `/events?org=${uniq('nope')}`);
check('public list unknown slug: empty', plu.status === 200 && plu.json.items.length === 0 && plu.json.next_cursor === null, plu.text);
const pla = await req('GET', '/events?limit=100');
check('public list: all published, shape', pla.status === 200 && pla.json.items.every((e) => e.status === 'published'), pla.text.slice(0, 200));
expectErr('public list limit=0 400', await req('GET', '/events?limit=0'), 400, 'validation_error');
check('public list with garbage token still works', [200, 401].includes((await req('GET', '/events', { token: 'garbage' })).status));
note('public list with garbage token', (await req('GET', '/events?limit=1', { token: 'garbage' })).status);
const ppub = await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { description: 'New desc' } });
check('PATCH published event allowed', ppub.status === 200 && ppub.json.event.description === 'New desc' && ppub.json.event.status === 'published', ppub.text);

expectErr('staff cancel 403', await req('POST', `${E}/${ev.id}/cancel`, { token: b.token }), 403, 'forbidden');
expectErr('outsider cancel 404', await req('POST', `${E}/${ev.id}/cancel`, { token: c.token }), 404, 'not_found');
expectErr('staff cancel unknown event: 404 before 403', await req('POST', `${E}/nope/cancel`, { token: b.token }), 404, 'not_found');
const can = await req('POST', `${E}/${ev.id}/cancel`, { token: a.token });
check('owner cancel 200 {event} cancelled', can.status === 200 && can.json.event.status === 'cancelled', can.text);
expectErr('cancel again 409 event_cancelled', await req('POST', `${E}/${ev.id}/cancel`, { token: a.token }), 409, 'event_cancelled');
expectErr('staff cancel cancelled: 403 before 409', await req('POST', `${E}/${ev.id}/cancel`, { token: b.token }), 403, 'forbidden');
expectErr('publish cancelled 409', await req('POST', `${E}/${ev.id}/publish`, { token: a.token }), 409, 'event_cancelled');
expectErr('PATCH cancelled 409', await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { title: 'z' } }), 409, 'event_cancelled');
expectErr('PATCH cancelled invalid body: 400 before 409', await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { title: 5 } }), 400, 'validation_error');
expectErr('add tt to cancelled 409', await req('POST', T, { token: a.token, body: { name: 'N', price_cents: 1, quantity: 1 } }), 409, 'event_cancelled');
expectErr('add invalid tt to cancelled: 400 before 409', await req('POST', T, { token: a.token, body: { name: 'N', price_cents: -1, quantity: 1 } }), 400, 'validation_error');
expectErr('edit tt of cancelled 409', await req('PATCH', `${T}/${tt.id}`, { token: a.token, body: { quantity: 9 } }), 409, 'event_cancelled');
expectErr('public GET cancelled 404', await req('GET', `/events/${ev.id}`), 404, 'not_found');
const gc = await req('GET', `${E}/${ev.id}`, { token: b.token });
check('member GET cancelled 200', gc.status === 200 && gc.json.event.status === 'cancelled', gc.text.slice(0, 100));
const pl2 = await req('GET', `/events?org=${org.slug}`);
check('cancelled event leaves public list', pl2.json.items.length === 0, pl2.text.slice(0, 200));
const dr = await mkEvent(a, org.id);
const cd = await req('POST', `${E}/${dr.id}/cancel`, { token: a.token });
check('draft can be cancelled', cd.status === 200 && cd.json.event.status === 'cancelled', cd.text);
const del = await req('DELETE', `${E}/${dr.id}`, { token: a.token });
check('DELETE event not available (404/405)', [404, 405].includes(del.status), del.status);
note('DELETE event', `${del.status} ${del.json?.error?.code}`);

sec('Ticket types: quantity vs sold');
{
  const e = await mkEvent(a, org.id);
  const t = await mkTT(a, org.id, e.id, { quantity: 5, price_cents: 1000 });
  await publish(a, org.id, e.id);
  const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 2 }]);
  check('order created for qty test', o.status === 201, o.text);
  const o2 = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
  await pay(c, o2.json.order.id);
  const d = await req('GET', `/events/${e.id}`);
  check('remaining = quantity - sold - held (5-1-2=2)', d.json.ticket_types[0].remaining === 2, d.json.ticket_types[0]);
  expectErr('lower quantity below sold+held 409', await req('PATCH', `${E}/${e.id}/ticket-types/${t.id}`, { token: a.token, body: { quantity: 2 } }), 409, 'quantity_below_sold');
  const eq = await req('PATCH', `${E}/${e.id}/ticket-types/${t.id}`, { token: a.token, body: { quantity: 3 } });
  check('lower quantity to exactly sold+held ok, remaining 0', eq.status === 200 && eq.json.ticket_type.remaining === 0, eq.text);
  const up = await req('PATCH', `${E}/${e.id}/ticket-types/${t.id}`, { token: a.token, body: { quantity: 8 } });
  check('raise quantity ok, remaining 5', up.status === 200 && up.json.ticket_type.remaining === 5, up.text);
  // patch event start into the past while published
  const pp = await req('PATCH', `${E}/${e.id}`, { token: a.token, body: { starts_at_local: '2020-01-01T10:00' } });
  note('PATCH published event start into the past', pp.status);
}
summary();
