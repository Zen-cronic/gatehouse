// Base spec: event PATCH follow-ups: a failed PATCH changes nothing, DST edges, long fields.
// Probes left open by 02-events.mjs.
import { req, sec, check, note, expectErr, mkUser, mkOrg, mkEvent } from './lib.mjs';
const a = await mkUser(); const org = await mkOrg(a);
const E = `/orgs/${org.id}/events`;
sec('Events: patch');
const ev = await mkEvent(a, org.id);
expectErr('PATCH gap time (Toronto) 400 invalid_local_time', await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { starts_at_local: '2027-03-14T02:30' } }), 400, 'invalid_local_time');
const g = await req('GET', `${E}/${ev.id}`, { token: a.token });
check('failed PATCH left event unchanged', g.json.event.starts_at_local === '2027-06-10T10:00');
const fb = await req('PATCH', `${E}/${ev.id}`, { token: a.token, body: { starts_at_local: '2026-11-01T01:30', ends_at_local: '2026-11-01T01:45' } });
note('patch fallback 2026-11-01 01:30', `${fb.status} ${fb.json?.event?.starts_at} ${fb.json?.event?.ends_at}`);
const T = `${E}/${ev.id}/ticket-types`;
for (const [l, o] of [['sales_start null', { sales_start: null }], ['sales_end null', { sales_end: null }], ['max_per_order null', { max_per_order: null }], ['description-like extra field', { description: 'x' }]]) {
  const r = await req('POST', T, { token: a.token, body: { name: 'N', price_cents: 1, quantity: 1, ...o } });
  note(`tt create ${l}`, `${r.status} ${r.json?.error?.message || ''}`);
}
const d = await req('POST', E, { token: a.token, body: { title: 'T', timezone: 'America/Toronto', starts_at_local: '2027-06-10T10:00', ends_at_local: '2027-06-10T12:00', description: null } });
note('event description null', `${d.status} ${d.json?.error?.message || ''}`);
const tz = await req('POST', E, { token: a.token, body: { title: 'T', description: 'd', timezone: 'America/Vancouver', starts_at_local: '2027-03-14T02:30', ends_at_local: '2027-03-14T05:00' } });
note('Vancouver 2027-03-14T02:30 (tzdata 2026 permanent PDT?)', `${tz.status} ${tz.json?.event?.starts_at || tz.json?.error?.code}`);
const ny = await req('POST', E, { token: a.token, body: { title: 'T', description: 'd', timezone: 'America/New_York', starts_at_local: '2027-03-14T02:00', ends_at_local: '2027-03-14T05:00' } });
expectErr('NY 02:00 exactly (gap start) invalid_local_time', ny, 400, 'invalid_local_time');
const long = await req('POST', E, { token: a.token, body: { title: 'T'.repeat(5000), description: 'd'.repeat(100000), timezone: 'America/Toronto', starts_at_local: '2027-06-10T10:00', ends_at_local: '2027-06-10T12:00' } });
note('long title 5000/desc 100k', `${long.status} ${long.json?.error?.message || ''}`);
const t300 = await req('POST', E, { token: a.token, body: { title: 'T'.repeat(300), description: 'd'.repeat(5000), timezone: 'America/Toronto', starts_at_local: '2027-06-10T10:00', ends_at_local: '2027-06-10T12:00' } });
note('title 300/desc 5000', `${t300.status} ${t300.json?.error?.message || ''}`);
