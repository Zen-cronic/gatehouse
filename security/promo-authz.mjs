// S-P1 (cross-event and cross-org promo codes) and S-P2 (team rules on the
// promo routes), against SPEC.md Addendum B section 1 and Addendum A.
//   node security/promo-authz.mjs      # BASE_URL defaults to http://localhost:8192
import {
  api, section, check, checkErr, summary, uniq, registerUser, createOrg, createEvent, createTicketType,
  publishEvent, addMember, mustPromo, promosPath, promoPath, promoCode, order, readPromo,
  createTeam, mustAddTeamMember, addOrgUser, createTeamEvent,
} from './promo-lib.mjs';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const good = (code) => ({ code: code ?? promoCode('AZ'), discount_type: 'percent', discount_value: 10 });

async function world(owner, org) {
  const ev = await createEvent(owner.token, org.id, { title: `Harbour Night ${uniq('e')}` });
  const tt = await createTicketType(owner.token, org.id, ev.id, { price_cents: 2000, quantity: 50 });
  const event = await publishEvent(owner.token, org.id, ev.id);
  return { owner, org, event, tt };
}
const remaining = async (w) => {
  const r = await api('GET', `/api/events/${w.event.id}`);
  return r.body?.ticket_types?.find((t) => t.id === w.tt.id)?.remaining;
};

// S-P1
section('S-P1 cross-event and cross-org');
const ownerA = await registerUser({ name: 'Amara Okafor' });
const ownerB = await registerUser({ name: 'Tobias Lindqvist' });
const orgA = await createOrg(ownerA.token, { name: 'Harbourline Concerts' });
const orgB = await createOrg(ownerB.token, { name: 'Northgate Theatre Company' });
const A1 = await world(ownerA, orgA);
const A2 = await world(ownerA, orgA);
const B1 = await world(ownerB, orgB);
const staffA = await registerUser({ name: 'Priya Raman' });
await addMember(ownerA.token, orgA.id, staffA.email, 'staff');
const pA1 = await mustPromo(ownerA.token, A1);
const pA2 = await mustPromo(ownerA.token, A2);
const pB1 = await mustPromo(ownerB.token, B1);
const buyer = await registerUser({ name: 'Mateo Castellano' });

const before = { A2: await remaining(A2), B1: await remaining(B1) };
let r = await order(buyer.token, A2.event.id, [{ ticket_type_id: A2.tt.id, quantity: 1 }], { promo: pA1.code });
checkErr('A1 code on an order for A2 (same org) is 400 invalid_promo_code', r, 400, 'invalid_promo_code');
r = await order(buyer.token, B1.event.id, [{ ticket_type_id: B1.tt.id, quantity: 1 }], { promo: pA1.code });
checkErr('org A code on an order for org B event is 400 invalid_promo_code', r, 400, 'invalid_promo_code');
r = await order(buyer.token, A1.event.id, [{ ticket_type_id: A1.tt.id, quantity: 1 }], { promo: pB1.code });
checkErr('org B code on an order for org A event is 400 invalid_promo_code', r, 400, 'invalid_promo_code');
check('refused cross-event orders held nothing', (await remaining(A2)) === before.A2 && (await remaining(B1)) === before.B1);
check('refused cross-event orders counted no redemption',
  (await readPromo(ownerA.token, A1, pA1.id)).redemptions === 0 && (await readPromo(ownerB.token, B1, pB1.id)).redemptions === 0);

const probes = [
  ['owner A', ownerA.token, 'GET', promosPath(orgA.id, B1.event.id), undefined, 'list via org A path with org B event id'],
  ['owner A', ownerA.token, 'POST', promosPath(orgA.id, B1.event.id), good(), 'create via org A path with org B event id'],
  ['owner A', ownerA.token, 'PATCH', promoPath(orgA.id, B1.event.id, pB1.id), { active: false }, 'patch org B promo via org A path + org B event'],
  ['owner A', ownerA.token, 'PATCH', promoPath(orgA.id, A1.event.id, pB1.id), { active: false }, 'patch org B promo id via org A path + A1 event'],
  ['owner A', ownerA.token, 'PATCH', promoPath(orgA.id, A2.event.id, pA1.id), { active: false }, 'patch A1 promo via A2 event path (same org)'],
  ['owner A', ownerA.token, 'GET', promosPath(orgB.id, B1.event.id), undefined, 'list via org B path'],
  ['owner A', ownerA.token, 'POST', promosPath(orgB.id, B1.event.id), good(), 'create via org B path'],
  ['owner A', ownerA.token, 'PATCH', promoPath(orgB.id, B1.event.id, pB1.id), { active: false }, 'patch via org B path'],
  ['owner A', ownerA.token, 'PATCH', promoPath(orgB.id, A1.event.id, pA1.id), { active: false }, 'patch own promo via org B path'],
  ['staff A', staffA.token, 'GET', promosPath(orgA.id, B1.event.id), undefined, 'list via org A path with org B event id'],
  ['staff A', staffA.token, 'PATCH', promoPath(orgA.id, A1.event.id, pB1.id), { active: false }, 'patch org B promo id via A1 path'],
  ['owner B', ownerB.token, 'GET', promosPath(orgB.id, A1.event.id), undefined, 'list via org B path with org A event id'],
  ['owner B', ownerB.token, 'POST', promosPath(orgB.id, A1.event.id), good(), 'create via org B path with org A event id'],
  ['owner B', ownerB.token, 'PATCH', promoPath(orgB.id, B1.event.id, pA1.id), { active: false }, 'patch org A promo id via own B1 path'],
  ['owner B', ownerB.token, 'PATCH', promoPath(orgB.id, A1.event.id, pA1.id), { active: false }, 'patch org A promo via org B path + A1'],
  ['owner B', ownerB.token, 'GET', promosPath(orgA.id, A1.event.id), undefined, 'list via org A path'],
  ['owner B', ownerB.token, 'PATCH', promoPath(orgA.id, A1.event.id, pA1.id), { max_redemptions: 1 }, 'patch via org A path'],
  ['buyer', buyer.token, 'GET', promosPath(orgA.id, A1.event.id), undefined, 'list as a non-member'],
  ['buyer', buyer.token, 'POST', promosPath(orgA.id, A1.event.id), good(), 'create as a non-member'],
  ['buyer', buyer.token, 'PATCH', promoPath(orgA.id, A1.event.id, pA1.id), { active: false }, 'patch as a non-member'],
  ['owner A', ownerA.token, 'PATCH', promoPath(orgA.id, A1.event.id, UNKNOWN), { active: false }, 'patch unknown promo id'],
  ['owner A', ownerA.token, 'GET', promosPath(orgA.id, UNKNOWN), undefined, 'list unknown event id'],
];
for (const [who, token, method, path, body, label] of probes) {
  const res = await api(method, path, { token, body });
  checkErr(`${who}: ${label} is 404`, res, 404, 'not_found');
}
// Bad body on a foreign path: 404 must come before 400.
r = await api('POST', promosPath(orgA.id, B1.event.id), { token: ownerA.token, body: { code: 'x' } });
checkErr('owner A: bad body on org B event via org A path is 404 (not 400)', r, 404, 'not_found');
r = await api('PATCH', promoPath(orgA.id, A1.event.id, pB1.id), { token: ownerA.token, body: { code: 'NEWCODE' } });
checkErr('owner A: forbidden field on org B promo id is 404 (not 400)', r, 404, 'not_found');

const a1 = await readPromo(ownerA.token, A1, pA1.id);
const a2 = await readPromo(ownerA.token, A2, pA2.id);
const b1 = await readPromo(ownerB.token, B1, pB1.id);
check('no promo changed after the cross-tenant probes', a1.active && a2.active && b1.active && a1.max_redemptions === null && b1.max_redemptions === null);
const listA1 = await api('GET', promosPath(orgA.id, A1.event.id), { token: ownerA.token });
check('A1 list holds only A1 promo codes', listA1.status === 200 && listA1.body.items.every((p) => p.event_id === A1.event.id) && listA1.body.items.length === 1);
const listB1 = await api('GET', promosPath(orgB.id, B1.event.id), { token: ownerB.token });
check('B1 list holds only B1 promo codes (no cross-org creation landed)', listB1.status === 200 && listB1.body.items.length === 1);
r = await api('POST', promosPath(orgA.id, A1.event.id), { token: ownerA.token, body: { ...good(), ticket_type_ids: [B1.tt.id] } });
checkErr('A1 promo limited to an org B ticket type is 400', r, 400);
r = await api('POST', promosPath(orgA.id, A1.event.id), { token: ownerA.token, body: { ...good(), ticket_type_ids: [A2.tt.id] } });
checkErr('A1 promo limited to an A2 ticket type is 400', r, 400);
r = await api('POST', promosPath(orgA.id, A1.event.id), { token: staffA.token, body: good() });
check('staff of org A (no teams) can create on A1', r.status === 201, `got ${r.status}`);

// S-P2
section('S-P2 team rules');
const owner = await registerUser({ name: 'Ingrid Halvorsen' });
const org = await createOrg(owner.token, { name: 'Lakeshore Arts Collective' });
const tMusic = await createTeam(owner.token, org.id, 'Music');
const tSports = await createTeam(owner.token, org.id, 'Sports');
const staffMusic = await addOrgUser(owner.token, org.id, 'staff', 'Kwame Mensah');
const leadMusic = await addOrgUser(owner.token, org.id, 'staff', 'Sofia Duarte');
const staffFree = await addOrgUser(owner.token, org.id, 'staff', 'Rahim Haddad');
await mustAddTeamMember(owner.token, org.id, tMusic.id, staffMusic.id, 'member');
await mustAddTeamMember(owner.token, org.id, tMusic.id, leadMusic.id, 'lead');
const evMusic = await createTeamEvent(owner.token, org.id, tMusic.id);
const evSports = await createTeamEvent(owner.token, org.id, tSports.id);
const evNone = await createTeamEvent(owner.token, org.id, null);
const W = (e) => ({ owner, org, event: e.event, tt: e.ticketType });
const pSports = await mustPromo(owner.token, W(evSports));
const pMusic = await mustPromo(owner.token, W(evMusic));
const pNone = await mustPromo(owner.token, W(evNone));

for (const [who, u] of [['staff in Music', staffMusic], ['lead of Music', leadMusic]]) {
  const t = u.token;
  checkErr(`${who}: list Sports event promos is 404`, await api('GET', promosPath(org.id, evSports.event.id), { token: t }), 404, 'not_found');
  checkErr(`${who}: create on Sports event is 404`, await api('POST', promosPath(org.id, evSports.event.id), { token: t, body: good() }), 404, 'not_found');
  checkErr(`${who}: patch Sports promo is 404`, await api('PATCH', promoPath(org.id, evSports.event.id, pSports.id), { token: t, body: { active: false } }), 404, 'not_found');
  checkErr(`${who}: bad body create on Sports event is 404 not 400`, await api('POST', promosPath(org.id, evSports.event.id), { token: t, body: { code: '!' } }), 404, 'not_found');
  checkErr(`${who}: bad body patch on Sports promo is 404 not 400`, await api('PATCH', promoPath(org.id, evSports.event.id, pSports.id), { token: t, body: { code: 'NOPE1' } }), 404, 'not_found');
  checkErr(`${who}: Sports promo id through Music event path is 404`, await api('PATCH', promoPath(org.id, evMusic.event.id, pSports.id), { token: t, body: { active: false } }), 404, 'not_found');
  for (const [name, e, p] of [['Music', evMusic, pMusic], ['no-team', evNone, pNone]]) {
    const l = await api('GET', promosPath(org.id, e.event.id), { token: t });
    check(`${who}: list ${name} event promos is 200`, l.status === 200, `got ${l.status}`);
    const c = await api('POST', promosPath(org.id, e.event.id), { token: t, body: good() });
    check(`${who}: create on ${name} event is 201`, c.status === 201, `got ${c.status}`);
    const pa = await api('PATCH', promoPath(org.id, e.event.id, p.id), { token: t, body: { max_redemptions: 500 } });
    check(`${who}: patch ${name} promo is 200`, pa.status === 200, `got ${pa.status}`);
  }
}
check('Sports promo unchanged after refused team probes', (await readPromo(owner.token, W(evSports), pSports.id)).active === true);
const sportsList = await api('GET', promosPath(org.id, evSports.event.id), { token: owner.token });
check('no promo was created on the Sports event by Music staff', sportsList.body?.items?.length === 1);
for (const [who, u] of [['staff in no team', staffFree], ['owner', owner]]) {
  const t = u.token;
  const l = await api('GET', promosPath(org.id, evSports.event.id), { token: t });
  check(`${who}: list Sports promos is 200`, l.status === 200, `got ${l.status}`);
  const c = await api('POST', promosPath(org.id, evSports.event.id), { token: t, body: good() });
  check(`${who}: create on Sports is 201`, c.status === 201, `got ${c.status}`);
  const pa = await api('PATCH', promoPath(org.id, evSports.event.id, pSports.id), { token: t, body: { max_redemptions: 900 } });
  check(`${who}: patch Sports promo is 200`, pa.status === 200, `got ${pa.status}`);
  const bad = await api('POST', promosPath(org.id, evSports.event.id), { token: t, body: { code: '!' } });
  checkErr(`${who}: bad body on Sports is 400 (allowed caller)`, bad, 400);
}
// A team change applies at once: Music staff removed from their team falls back to rule 3? Only owner can do it.
summary();
