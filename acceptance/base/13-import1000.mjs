// Base spec: a CSV import of 1,000 rows, then the export and attendee pages.
// Prints counts; no pass or fail.
import { req, note, mkUser, mkOrg, mkEvent, mkTT, publish } from './lib.mjs';
const a = await mkUser('Owner A'); const org = await mkOrg(a);
const e = await mkEvent(a, org.id); await mkTT(a, org.id, e.id, { name: 'GA', quantity: 1000 }); await publish(a, org.id, e.id);
const csv = 'email,name,ticket_type\n' + Array.from({ length: 1000 }, (_, i) => `bulk${i}@example.com,Bulk ${i},GA`).join('\n');
const f = new FormData(); f.append('file', new Blob([csv]), 'a.csv');
const t0 = Date.now(); const im = await req('POST', `/orgs/${org.id}/events/${e.id}/attendees/import`, { token: a.token, form: f });
note('1000 valid rows, no trailing newline', `${im.status} imported=${im.json?.imported} errors=${im.json?.errors?.length} in ${Date.now() - t0}ms`);
const g = await req('GET', `/events/${e.id}`); note('remaining', g.json.ticket_types[0].remaining);
const ex = await req('GET', `/orgs/${org.id}/events/${e.id}/attendees.csv`, { token: a.token });
note('export lines', ex.text.trim().split(/\r?\n/).length);
const at = await req('GET', `/orgs/${org.id}/events/${e.id}/attendees`, { token: a.token }); note('attendees default page', `${at.json.items.length} next=${!!at.json.next_cursor}`);
const codes = new Set(); let cur = null, n = 0; do { const r = await req('GET', `/orgs/${org.id}/events/${e.id}/attendees?limit=100${cur ? '&cursor=' + encodeURIComponent(cur) : ''}`, { token: a.token }); for (const t of r.json.items) { codes.add(t.id); n++; } cur = r.json.next_cursor; } while (cur);
note('walked attendee pages: rows / distinct ids', `${n} / ${codes.size}`);
