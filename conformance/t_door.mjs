// Check-in, attendees, CSV import and export, cover images, sentence by sentence.
import { BASE, api, reg, mkOrg, mkEvent, mkTT, publish, setup, buy, addMember, key, uniq, check, expect, summary } from './lib.mjs';
const { owner, org, event, ticketType } = await setup({ quantity: 50 }); const E = `/api/orgs/${org.id}/events/${event.id}`;
const staff = await reg('Sam Staff'); await addMember(owner.token, org.id, staff.email, 'staff'); const out = await reg('Otto Outside');
const b = await reg('Ann O\'Neil 100%_done'); const g = await buy(b.token, event.id, ticketType.id, 3); const [t1, t2, t3] = g.tickets;
const CI = (tok, code, ev = E) => api('POST', `${ev}/check-in`, { token: tok, body: { code } });
// check-in
const c1 = await CI(staff.token, t1.code); expect('staff checks in', c1, 200); check('{ticket} checked_in with checked_in_at (UTC Z)', c1.body.ticket.status === 'checked_in' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(c1.body.ticket.checked_in_at) && c1.body.ticket.id === t1.id);
expect('second check-in -> 409 already_checked_in', await CI(owner.token, t1.code), 409, 'already_checked_in');
const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => CI(i % 2 ? owner.token : staff.token, t2.code))); check('8 scanners at once: exactly one 200, 7 already_checked_in', rs.filter((r) => r.status === 200).length === 1 && rs.filter((r) => r.code === 'already_checked_in').length === 7, rs.map((r) => r.status).join());
await api('POST', `/api/orgs/${org.id}/orders/${g.order.id}/refunds`, { token: owner.token, body: { ticket_ids: [t3.id] }, headers: { 'idempotency-key': key() } });
expect('void ticket -> 409 ticket_void', await CI(staff.token, t3.code), 409, 'ticket_void'); expect('unknown code -> 404', await CI(staff.token, 'no-such-code'), 404, 'not_found');
const ev2 = await mkEvent(owner.token, org.id); const tt2 = await mkTT(owner.token, org.id, ev2.id); await publish(owner.token, org.id, ev2.id); const g2 = await buy(b.token, ev2.id, tt2.id, 1);
expect('a ticket of a different event -> 404', await CI(staff.token, g2.tickets[0].code), 404, 'not_found');
expect('outsider -> 404', await CI(out.token, t1.code), 404, 'not_found'); expect('buyer (not a member) -> 404', await CI(b.token, t1.code), 404, 'not_found'); expect('no token -> 401', await api('POST', `${E}/check-in`, { body: { code: t1.code } }), 401, 'unauthenticated'); expect('missing code -> 400', await api('POST', `${E}/check-in`, { token: staff.token, body: {} }), 400, 'validation_error'); expect('code not a string -> 400', await CI(staff.token, 12345), 400, 'validation_error');
// CSV import
const imp = (text, tok = staff.token, ev = E, name = 'a.csv') => { const fd = new FormData(); fd.append('file', new Blob([text], { type: 'text/csv' }), name); return api('POST', `${ev}/attendees/import`, { token: tok, form: fd }); };
const i1 = await imp('email,name,ticket_type\nIMA@Example.com,"=SUM(A1:A9)",General\nbad-email,Bo Lee,General\nzed@example.com,,General\nyan@example.com,Yan Wu,Nope\nwu@example.com,"Wu, Li",General\n\npercent@example.com,100%_done,General\n');
check('import: 3 imported, 3 errors with rows counted from 1 (2, 3, 4)', i1.status === 200 && i1.body.imported === 3 && i1.body.errors.map((e) => e.row).join() === '2,3,4' && i1.body.errors.every((e) => typeof e.reason === 'string' && e.reason), JSON.stringify(i1.body));
expect('wrong header -> 400', await imp('mail,name,ticket_type\na@example.com,A B,General\n'), 400, 'validation_error'); expect('no file part -> 400', await api('POST', `${E}/attendees/import`, { token: staff.token, form: (() => { const f = new FormData(); f.append('other', 'x'); return f; })() }), 400, 'validation_error');
expect('over 1,000 data rows -> 413', await imp('email,name,ticket_type\n' + 'a@example.com,A B,General\n'.repeat(1001)), 413, 'payload_too_large'); expect('exactly 1,000 rows over remaining -> 409 sold_out', await imp('email,name,ticket_type\n' + 'a@example.com,A B,General\n'.repeat(1000)), 409, 'sold_out');
expect('over 1 MB -> 413', await imp('email,name,ticket_type\n' + ('a@example.com,' + 'x'.repeat(190) + ',General\n').repeat(5200)), 413, 'payload_too_large');
const small = await mkTT(owner.token, org.id, event.id, { name: 'Tiny', quantity: 2 });
const i2 = await imp('email,name,ticket_type\na1@example.com,A One,Tiny\na2@example.com,A Two,Tiny\na3@example.com,A Three,Tiny\nok@example.com,Ok Kay,General\n'); expect('more than remaining for one type -> 409 sold_out', i2, 409, 'sold_out');
check('... and nothing was created', (await api('GET', `${E}/attendees?q=ok@example.com`, { token: staff.token })).body.items.length === 0);
expect('outsider import -> 404', await imp('email,name,ticket_type\n', out.token), 404, 'not_found');
// attendees
const A = (q, tok = staff.token) => api('GET', `${E}/attendees${q}`, { token: tok }); const all = await A('?limit=100');
check('attendees: 6 tickets with holder and status; imported has order_id null, price 0', all.status === 200 && all.body.items.length === 6 && all.body.items.every((x) => x.holder_email && x.status) && all.body.items.filter((x) => x.order_id === null && x.price_cents === 0).length === 3, String(all.body.items?.length));
check('imported email lower-cased', all.body.items.some((x) => x.holder_email === 'ima@example.com'));
check('?q= case-insensitive on name', (await A('?q=o%27neil')).body.items.length === 3); check('?q= on email', (await A('?q=WU@EXAMPLE')).body.items.length === 1);
check('?q=% is literal (only names with %)', (await A('?q=%25')).body.items.length === 4, String((await A('?q=%25')).body.items.length)); check('?q=_ is literal', (await A('?q=_done')).body.items.length === 4, String((await A('?q=_done')).body.items.length)); check('?q=0%_d matches literally', (await A('?q=0%25_d')).body.items.length === 4);
check('?q with no match -> empty', (await A('?q=zzzz')).body.items.length === 0); const pg = await A('?limit=2'); check('paginated', pg.body.items.length === 2 && !!pg.body.next_cursor); expect('outsider -> 404', await A('', out.token), 404, 'not_found');
// export
const ex = await api('GET', `${E}/attendees.csv`, { token: staff.token }); const lines = ex.text.split('\r\n').filter(Boolean);
check('export 200 text/csv, header columns in order', ex.status === 200 && /^text\/csv/.test(ex.headers.get('content-type')) && /^ticket_id,email,name,ticket_type,(seat,)?status,checked_in_at$/.test(lines[0]), lines[0]);
check('every ticket in every status (6 rows: valid, void, checked_in)', lines.length === 7 && ['valid', 'void', 'checked_in'].every((s) => lines.some((l) => l.includes(`,${s},`))), String(lines.length));
check('formula cell is neutralised (no cell starts with =)', !lines.some((l) => /(^|,)"?=/.test(l)) && lines.some((l) => l.includes("'=SUM")), lines.find((l) => l.includes('SUM')));
check('a name with a comma is quoted', lines.some((l) => l.includes('"Wu, Li"'))); check('checked_in_at filled only for checked-in rows', lines.filter((l) => /Z$/.test(l)).length === 2 && lines.filter((l) => l.includes(',checked_in,')).length === 2);
check('no ticket code in the export', !g.tickets.some((t) => ex.text.includes(t.code))); expect('outsider export -> 404', await api('GET', `${E}/attendees.csv`, { token: out.token }), 404, 'not_found');
// covers
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'); const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]), Buffer.alloc(200)]);
const put = (bytes, tok = staff.token, name = 'x.bin', type = 'application/octet-stream') => { const fd = new FormData(); fd.append('file', new Blob([bytes], { type }), name); return api('PUT', `${E}/cover`, { token: tok, form: fd }); };
expect('no cover yet -> 404', await api('GET', `/api/events/${event.id}/cover`), 404, 'not_found'); check('cover_url null before upload', (await api('GET', `/api/events/${event.id}`)).body.event.cover_url === null);
const p1 = await put(png, staff.token, 'photo.jpg', 'image/jpeg'); check('PNG named .jpg with a JPEG content type: 200 {cover_url}', p1.status === 200 && typeof p1.body.cover_url === 'string', `${p1.status} ${p1.code}`);
const g1 = await fetch(`${BASE}${p1.body.cover_url.startsWith('/') ? p1.body.cover_url : new URL(p1.body.cover_url).pathname}`); check('served as image/png (from the contents), same bytes', g1.headers.get('content-type') === 'image/png' && Buffer.from(await g1.arrayBuffer()).equals(png), g1.headers.get('content-type'));
check('event objects include cover_url', (await api('GET', `/api/events/${event.id}`)).body.event.cover_url === p1.body.cover_url && (await api('GET', E, { token: staff.token })).body.event.cover_url === p1.body.cover_url);
expect('JPEG replaces it', await put(jpg, owner.token, 'x.png', 'image/png'), 200); const g2c = await fetch(`${BASE}/api/events/${event.id}/cover`); check('new upload replaces the old one, image/jpeg', g2c.headers.get('content-type') === 'image/jpeg' && (await g2c.arrayBuffer()).byteLength === jpg.length);
expect('GIF -> 400 unsupported_media_type', await put(Buffer.from('GIF89a' + 'x'.repeat(100)), staff.token, 'x.png', 'image/png'), 400, 'unsupported_media_type'); expect('text -> 400 unsupported_media_type', await put(Buffer.from('hello'), staff.token), 400, 'unsupported_media_type');
expect('5 MB + 1 byte -> 413', await put(Buffer.concat([png, Buffer.alloc(5242880 + 1 - png.length)])), 413, 'payload_too_large'); expect('exactly 5 MB PNG ok', await put(Buffer.concat([png, Buffer.alloc(5242880 - png.length)])), 200);
expect('outsider upload -> 404', await put(png, out.token), 404, 'not_found'); expect('no token upload -> 401', await api('PUT', `${E}/cover`, { form: (() => { const f = new FormData(); f.append('file', new Blob([png]), 'a.png'); return f; })() }), 401, 'unauthenticated');
const dr = await mkEvent(owner.token, org.id); const fdd = new FormData(); fdd.append('file', new Blob([png]), 'a.png'); expect('upload to a draft ok', await api('PUT', `/api/orgs/${org.id}/events/${dr.id}/cover`, { token: staff.token, form: fdd }), 200); expect('draft cover on the public route -> 404', await api('GET', `/api/events/${dr.id}/cover`), 404, 'not_found');
summary();
