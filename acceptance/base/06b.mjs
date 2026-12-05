// Base spec: cover uploads with real JPEG and PNG files from img/, and attendee list follow-ups.
// Checks content types and replacement.
import fs from 'node:fs';
import { req, sec, check, note, expectErr, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay } from './lib.mjs';
const a = await mkUser('Owner'); const org = await mkOrg(a);
const ev = await mkEvent(a, org.id); const ga = await mkTT(a, org.id, ev.id); await publish(a, org.id, ev.id);
const COV = `/orgs/${org.id}/events/${ev.id}/cover`;
const up = (buf, filename = 'c.bin', type = 'application/octet-stream') => { const f = new FormData(); f.append('file', new Blob([buf], { type }), filename); return req('PUT', COV, { token: a.token, form: f }); };
sec('Cover images');
const realJpg = fs.readFileSync(new URL('./img/real.jpg', import.meta.url)); const realPng = fs.readFileSync(new URL('./img/real.png', import.meta.url));
const r1 = await up(realJpg);
check('real JPEG (sips-encoded) upload 200', r1.status === 200, r1.text);
const g1 = await req('GET', `/events/${ev.id}/cover`);
check('served image/jpeg, bytes identical', g1.headers.get('content-type') === 'image/jpeg' && g1.buf.equals(realJpg), [g1.headers.get('content-type'), g1.buf.length, realJpg.length]);
const r2 = await up(realPng);
const g2 = await req('GET', `/events/${ev.id}/cover`);
check('PNG replaces JPEG; served image/png', r2.status === 200 && g2.headers.get('content-type') === 'image/png' && g2.buf.equals(realPng));
const variants = {
  'JPEG magic FFD8FFE0+JFIF header+EOI only': Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0'), Buffer.from([1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])]),
  'JPEG magic FFD8FF + junk': Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xdb]), Buffer.alloc(200, 0x41)]),
  'JPEG 3 magic bytes only': Buffer.from([0xff, 0xd8, 0xff]),
  'JPEG truncated real (first 60%)': realJpg.subarray(0, Math.floor(realJpg.length * 0.6)),
  'JPEG Exif-style FFD8FFE1': Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08]), Buffer.from('Exif\0\0'), Buffer.from([0xff, 0xd9])]),
  'PNG signature only (8 bytes)': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'PNG signature + junk': Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 0x41)]),
  'PNG signature + IHDR only (no IDAT/IEND)': realPng.subarray(0, 33),
  'PNG truncated real (drop IEND)': realPng.subarray(0, realPng.length - 12),
};
for (const [label, buf] of Object.entries(variants)) { const r = await up(buf); note(`cover variant: ${label}`, `${r.status} ${r.json?.error?.code || 'ok'}`); }
const g3 = await req('GET', `/events/${ev.id}/cover`);
note('cover now served as', `${g3.headers.get('content-type')} len=${g3.buf.length}`);

sec('Attendees');
const c = await mkUser('Zed Unique'); const o = await mkOrder(c, ev.id, [{ ticket_type_id: ga.id, quantity: 2 }]); await pay(c, o.json.order.id);
const d = await mkUser('Other Person'); const o2 = await mkOrder(d, ev.id, [{ ticket_type_id: ga.id, quantity: 1 }]); await pay(d, o2.json.order.id);
const AT = `/orgs/${org.id}/events/${ev.id}/attendees`;
const local = c.email.split('@')[0];
const q1 = await req('GET', `${AT}?q=${encodeURIComponent(local.toUpperCase())}`, { token: a.token });
check('q by email substring, case-insensitive', q1.json.items.length === 2 && q1.json.items.every((t) => t.holder_email === c.email), q1.json.items.map((t) => t.holder_email));
const q2 = await req('GET', `${AT}?q=${encodeURIComponent('@EXAMPLE.co')}`, { token: a.token });
check('q "@EXAMPLE.co" matches all 3', q2.json.items.length === 3);
const all = await req('GET', AT, { token: a.token });
const ts = all.json.items.map((t) => Date.parse(t.created_at));
check('attendees oldest first', ts.every((t, i) => i === 0 || t >= ts[i - 1]) && all.json.items[0].holder_email === c.email);
