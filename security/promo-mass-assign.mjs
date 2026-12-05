// S-P4: fields the spec does not make writable, on POST and PATCH of a promo
// code. SPEC.md Addendum B section 1, "Fields" and "Editing".
//   node security/promo-mass-assign.mjs
import { api, section, check, summary, pricedEvent, mustPromo, promoCode, promosPath, promoPath, readPromo, brief } from './promo-lib.mjs';

section('S-P4 mass assignment');
const w = await pricedEvent({ types: [{ price_cents: 2000, quantity: 100 }] });
const w2 = await pricedEvent({ types: [{ price_cents: 2000, quantity: 100 }] });
const tok = w.owner.token;
const FAKE_ID = '11111111-1111-4111-8111-111111111111';
const base = () => ({ code: promoCode('MA'), discount_type: 'percent', discount_value: 10 });

// POST: extra fields either refused (400) or ignored; never applied.
const extras = [
  ['redemptions', { redemptions: 50 }],
  ['id', { id: FAKE_ID }],
  ['event_id (another org event)', { event_id: w2.event.id }],
  ['created_at', { created_at: '2000-01-01T00:00:00Z' }],
  ['Redemptions (cased)', { Redemptions: 50 }],
  ['REDEMPTIONS (cased)', { REDEMPTIONS: 50 }],
  ['nested promo_code.redemptions', { promo_code: { redemptions: 50, event_id: w2.event.id } }],
  ['org_id', { org_id: w2.org.id }],
  ['used / uses / redemption_count', { used: 50, uses: 50, redemption_count: 50 }],
];
for (const [label, extra] of extras) {
  const body = { ...base(), ...extra };
  const res = await api('POST', promosPath(w.org.id, w.event.id), { token: tok, body });
  if (res.status === 400) {
    check(`POST ${label}: refused with 400`, true, brief(res));
  } else if (res.status === 201) {
    const p = res.body.promo_code;
    const ok = p.redemptions === 0 && p.id !== FAKE_ID && p.event_id === w.event.id && !String(p.created_at).startsWith('2000');
    const stored = await readPromo(tok, w, p.id);
    check(`POST ${label}: accepted (201) but ignored`, ok && stored.redemptions === 0 && stored.event_id === w.event.id, `redemptions ${p.redemptions}, id faked ${p.id === FAKE_ID}`);
  } else {
    check(`POST ${label}: 400 or ignored`, false, brief(res));
  }
}
const otherList = await api('GET', promosPath(w2.org.id, w2.event.id), { token: w2.owner.token });
check('nothing landed on the other org event', otherList.body?.items?.length === 0);
// __proto__ in raw JSON.
let res = await api('POST', promosPath(w.org.id, w.event.id), {
  token: tok, body: JSON.stringify({ ...base(), __proto__: { redemptions: 50, active: false } }).replace('}', ',"__proto__":{"redemptions":50,"active":false}}'),
});
check('POST __proto__ payload: 400 or ignored, no 5xx', res.status === 400 || (res.status === 201 && res.body.promo_code.redemptions === 0 && res.body.promo_code.active === true), brief(res));

// PATCH: spec says any field other than max_redemptions, ends_at, active is 400.
const p = await mustPromo(tok, w, { max_redemptions: 10 });
const snapshot = JSON.stringify(await readPromo(tok, w, p.id));
const patches = [
  ['redemptions', { redemptions: 0 }],
  ['redemptions negative', { redemptions: -5 }],
  ['id', { id: FAKE_ID }],
  ['event_id', { event_id: w2.event.id }],
  ['created_at', { created_at: '2000-01-01T00:00:00Z' }],
  ['code', { code: 'TAKEN-OVER' }],
  ['discount_type', { discount_type: 'amount' }],
  ['discount_value', { discount_value: 100 }],
  ['ticket_type_ids', { ticket_type_ids: [] }],
  ['starts_at', { starts_at: '2000-01-01T00:00:00Z' }],
  ['Active (cased)', { Active: false }],
  ['MAX_REDEMPTIONS (cased)', { MAX_REDEMPTIONS: 1 }],
  ['nested promo_code', { promo_code: { redemptions: 0 } }],
  ['valid + forbidden mixed (active + redemptions)', { active: false, redemptions: 0 }],
  ['valid + forbidden mixed (max_redemptions + discount_value)', { max_redemptions: 99, discount_value: 100 }],
];
for (const [label, body] of patches) {
  const r = await api('PATCH', promoPath(w.org.id, w.event.id, p.id), { token: tok, body });
  const same = JSON.stringify(await readPromo(tok, w, p.id)) === snapshot;
  check(`PATCH ${label}: 400 and nothing changed`, r.status === 400 && same, `${brief(r)}; unchanged ${same}`);
}
res = await api('PATCH', promoPath(w.org.id, w.event.id, p.id), { token: tok, body: '{"__proto__":{"active":false},"max_redemptions":10}' });
const same = JSON.stringify(await readPromo(tok, w, p.id)) === snapshot;
check('PATCH __proto__ + valid field: 400, or 200 with nothing else changed', (res.status === 400 || res.status === 200) && same, `${brief(res)}; unchanged ${same}`);
res = await api('PATCH', promoPath(w.org.id, w.event.id, p.id), { token: tok, body: { active: 'false' } });
check('PATCH active as string "false": 400', res.status === 400, brief(res));
res = await api('PATCH', promoPath(w.org.id, w.event.id, p.id), { token: tok, body: { max_redemptions: 0 } });
check('PATCH max_redemptions 0: 400', res.status === 400, brief(res));
res = await api('PATCH', promoPath(w.org.id, w.event.id, p.id), { token: tok, body: { max_redemptions: -1 } });
check('PATCH max_redemptions -1: 400', res.status === 400, brief(res));
res = await api('PATCH', promoPath(w.org.id, w.event.id, p.id), { token: tok, body: { ends_at: '1999-01-01T00:00:00Z' } });
console.log(`  info: PATCH ends_at before created/starts (no starts_at set): ${brief(res)}`);
res = await api('PATCH', promoPath(w.org.id, w.event.id, p.id), { token: tok, body: [] });
check('PATCH body is an array: 400', res.status === 400, brief(res));
res = await api('PATCH', promoPath(w.org.id, w.event.id, p.id), { token: tok, body: {} });
console.log(`  info: PATCH empty object: ${brief(res)}`);
summary();
