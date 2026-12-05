// S-P3: the four invalid_promo_code cases must look the same to a buyer
// (status, code, message, headers, shape, timing), and a refused request
// must hold and count nothing. SPEC.md Addendum B section 1, "Using a code".
//   node security/promo-guess.mjs [rounds]   # rounds per case, default 60
import {
  api, section, check, summary, pricedEvent, mustPromo, patchPromo, promoCode, order, readPromo, isoIn, median,
} from './promo-lib.mjs';

const ROUNDS = Number(process.argv[2] || 60);
section('S-P3 guessing codes');
const w = await pricedEvent({ types: [{ price_cents: 2000, quantity: 1000 }, { price_cents: 3000, quantity: 1000 }] });
const [t1, t2] = w.types;
const tok = w.owner.token;
const inactive = await mustPromo(tok, w);
await patchPromo(tok, w, inactive.id, { active: false });
const future = await mustPromo(tok, w, { starts_at: isoIn(86400), ends_at: isoIn(2 * 86400) });
const past = await mustPromo(tok, w, { starts_at: isoIn(-2 * 86400), ends_at: isoIn(-86400) });
const other = await mustPromo(tok, w, { ticket_type_ids: [t2.id] });
const valid = await mustPromo(tok, w); // control: must work
const cases = {
  unknown: promoCode('GUESS'),
  inactive: inactive.code,
  future: future.code,
  past: past.code,
  not_applicable: other.code,
  malformed: 'a!',
};
const items = [{ ticket_type_id: t1.id, quantity: 1 }];
const shape = (res) => {
  const hs = [...res.headers.keys()].filter((h) => !['date', 'content-length', 'x-request-id', 'etag'].includes(h)).sort();
  const hv = Object.fromEntries(hs.map((h) => [h, res.headers.get(h)]));
  const keys = JSON.stringify(res.body, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v));
  return JSON.stringify({ s: res.status, hv, body: keys, len: res.text.length });
};

// One sample per case to compare the answers.
const first = {};
for (const [name, code] of Object.entries(cases)) first[name] = await order(w.buyer.token, w.event.id, items, { promo: code });
for (const [name, res] of Object.entries(first)) {
  console.log(`  ${name}: ${res.status} ${res.body?.error?.code} "${res.body?.error?.message}" len=${res.text.length}`);
}
const base = shape(first.unknown);
for (const name of ['inactive', 'future', 'past', 'not_applicable']) {
  const res = first[name];
  check(`${name}: 400 invalid_promo_code`, res.status === 400 && res.body?.error?.code === 'invalid_promo_code', `${res.status} ${res.body?.error?.code}`);
  check(`${name}: same status, body, message and headers as unknown`, shape(res) === base);
}
check('unknown: 400 invalid_promo_code', first.unknown.status === 400 && first.unknown.body?.error?.code === 'invalid_promo_code');
console.log(`  malformed vs unknown identical: ${shape(first.malformed) === base} (informational; the format rule is public)`);

// Timing: interleaved rounds so drift hits every case alike.
const times = Object.fromEntries(Object.keys(cases).map((k) => [k, []]));
const names = Object.keys(cases);
for (let i = 0; i < ROUNDS; i++) {
  for (const name of [...names].sort(() => Math.random() - 0.5)) {
    const t0 = performance.now();
    const res = await order(w.buyer.token, w.event.id, items, { promo: cases[name] });
    times[name].push(performance.now() - t0);
    if (res.status !== first[name].status) console.log(`  drift: ${name} answered ${res.status}`);
  }
}
const med = Object.fromEntries(names.map((n) => [n, median(times[n])]));
for (const n of names) {
  const s = [...times[n]].sort((a, b) => a - b);
  console.log(`  ${n.padEnd(15)} n=${s.length} median=${med[n].toFixed(2)}ms p10=${s[Math.floor(s.length * 0.1)].toFixed(2)} p90=${s[Math.floor(s.length * 0.9)].toFixed(2)}`);
}
const four = ['unknown', 'inactive', 'future', 'past', 'not_applicable'];
const meds = four.map((n) => med[n]);
const spread = Math.max(...meds) - Math.min(...meds);
// Threshold: 1 ms or 15 % of the smallest median, whichever is larger.
const limit = Math.max(1, 0.15 * Math.min(...meds));
check(`median spread across the five refusals ${spread.toFixed(2)} ms is under ${limit.toFixed(2)} ms`, spread < limit);

// Nothing held, nothing counted, no order exists for the buyer.
const ev = await api('GET', `/api/events/${w.event.id}`);
const rem = ev.body.ticket_types.find((t) => t.id === t1.id).remaining;
check('no inventory held by refused requests', rem === 1000, `remaining ${rem}`);
for (const p of [inactive, future, past, other]) {
  check(`redemptions of ${p === inactive ? 'inactive' : p === future ? 'future' : p === past ? 'past' : 'not_applicable'} code still 0`, (await readPromo(tok, w, p.id)).redemptions === 0);
}
const mine = await api('GET', '/api/me/orders', { token: w.buyer.token });
check('buyer has no orders after refused requests', mine.status === 200 && mine.body.items.length === 0, `items ${mine.body?.items?.length}`);
const ok = await order(w.buyer.token, w.event.id, items, { promo: valid.code.toLowerCase() });
check('control: the valid code (lower case) still works for the same buyer', ok.status === 201, `got ${ok.status}`);
summary();
