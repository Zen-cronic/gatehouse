// Base spec: probes cover type detection with tiny and unusual JPEG and PNG files.
// Prints what the API accepts; no pass or fail.
import fs from 'node:fs';
import { req, note, mkUser, mkOrg, mkEvent } from './lib.mjs';
const a = await mkUser('Owner'); const org = await mkOrg(a); const ev = await mkEvent(a, org.id);
const COV = `/orgs/${org.id}/events/${ev.id}/cover`;
const up = (buf) => { const f = new FormData(); f.append('file', new Blob([buf]), 'c.bin'); return req('PUT', COV, { token: a.token, form: f }); };
const tinyProg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const tiny125 = Buffer.from('FFD8FFDB00430003020202020203020202030303030406040404040408060605060908 0A0A090809090A0C0F0C0A0B0E0B09090D110D0E0F101011100A0C12131210130F101010FFC9000B080001000101011100FFCC000600101005FFDA0008010100003F00D2CF20FFD9'.replace(/\s/g, ''), 'hex');
const real = fs.readFileSync(new URL('./img/real.jpg', import.meta.url));
// widely used 1x1 PNGs
const png1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const png2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const png3 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64');
const v = {
  'tiny progressive JPEG (no EOI), common test fixture': tinyProg,
  'same + FFD9 appended': Buffer.concat([tinyProg, Buffer.from([0xff, 0xd9])]),
  '125-byte "smallest JPEG" (SOF9)': tiny125,
  'real JPEG without last 2 bytes (EOI)': real.subarray(0, real.length - 2),
  'real JPEG + trailing junk': Buffer.concat([real, Buffer.alloc(50, 0)]),
  'common 1x1 PNG fixture A': png1, 'common 1x1 PNG fixture B': png2, 'common 1x1 PNG fixture C': png3,
  'PNG fixture A + trailing junk': Buffer.concat([png1, Buffer.alloc(20, 0x41)]),
  'PNG sig + valid IHDR + IEND (no IDAT)': Buffer.concat([png1.subarray(0, 33), png1.subarray(png1.length - 12)]),
};
for (const [l, b] of Object.entries(v)) { const r = await up(b); note(l, `${b.length}B -> ${r.status} ${r.json?.error?.code || 'ok'} ${r.json?.error?.message || ''}`); }
