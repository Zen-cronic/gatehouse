// FT-S4: a team lead's ledger covers exactly the events the lead leads.
//
//   BASE_URL=http://localhost:8189 node security/ft-s4-lead-ledger.mjs
//
// Org A: teams T1 > T1c and T2. Events E1 (T1), E1c (T1c), E2 (T2), E0 (no
// team), each with a different fee and tax rate. Org B: one event. Orders
// are paid on every event, some tickets refunded, E1c cancelled. Then each
// caller's ledger is compared with what the tickets themselves say.

import {
  addMember, addTeamMember, api, buyAndPay, createEvent, createOrg, createTeam, createTicketType, publish, readLedger,
  refund, registerUser, reporter,
} from './ft-lib.mjs';

const r = reporter('FT-S4 lead ledger');

const ownerA = await registerUser('Beatrice Lowe');
const ownerB = await registerUser('Hamid Rahimi');
const lead1 = await registerUser('Clara Jensen'); // lead of T1: leads E1 and E1c
const leadC = await registerUser('Felix Dubois'); // lead of T1c only
const lead2 = await registerUser('Yara Mansour'); // lead of T2
const member1 = await registerUser('Ruben Ortega'); // member of T1
const staff = await registerUser('Wen Li'); // staff in no team
const buyer = await registerUser('Nadia Petrova');

const orgA = await createOrg(ownerA, 'Copperfield Events');
const orgB = await createOrg(ownerB, 'Bluewater Live');
for (const u of [lead1, leadC, lead2, member1, staff]) await addMember(ownerA, orgA.id, u, 'staff');
const t1 = await createTeam(ownerA.token, orgA.id, 'Toronto');
const t1c = await createTeam(ownerA.token, orgA.id, 'Toronto Music', t1.id);
const t2 = await createTeam(ownerA.token, orgA.id, 'Ottawa');
await addTeamMember(ownerA.token, orgA.id, t1.id, lead1.id, 'lead');
await addTeamMember(ownerA.token, orgA.id, t1c.id, leadC.id, 'lead');
await addTeamMember(ownerA.token, orgA.id, t2.id, lead2.id, 'lead');
await addTeamMember(ownerA.token, orgA.id, t1.id, member1.id, 'member');

const mk = async (owner, org, name, tax, team, price, fee) => {
  const ev = await createEvent(owner.token, org.id, { title: name, tax_rate_bps: tax, team_id: team });
  const tt = await createTicketType(owner.token, org.id, ev.id, { price_cents: price, fee_cents: fee, quantity: 100 });
  await publish(owner.token, org.id, ev.id);
  return { ev, tt, orders: [] };
};
const E = {
  E1: await mk(ownerA, orgA, 'Toronto Jazz Night', 1300, t1.id, 4000, 250),
  E1c: await mk(ownerA, orgA, 'Toronto Indie Showcase', 500, t1c.id, 1999, 99),
  E2: await mk(ownerA, orgA, 'Ottawa Comedy Hour', 2500, t2.id, 3333, 1000),
  E0: await mk(ownerA, orgA, 'Open House', 700, null, 1500, 50),
  EB: await mk(ownerB, orgB, 'Bluewater Gala', 1000, undefined, 7000, 300),
};

for (const [, e] of Object.entries(E)) {
  for (const q of [2, 3]) e.orders.push(await buyAndPay(buyer, e.ev.id, [{ ticket_type_id: e.tt.id, quantity: q }]));
}
// Refund one ticket on E1, E2, E0 and EB; cancel E1c after refunding one of its tickets.
for (const key of ['E1', 'E2', 'E0', 'E1c']) {
  const o = E[key].orders[1];
  const res = await refund(ownerA, orgA.id, o.order.id, [o.tickets[0].id]);
  if (res.status !== 201) throw new Error(`setup refund ${key}: ${res.status} ${res.body?.error?.code ?? ''}`);
}
{
  const o = E.EB.orders[1];
  const res = await refund(ownerB, orgB.id, o.order.id, [o.tickets[0].id]);
  if (res.status !== 201) throw new Error(`setup refund EB: ${res.status}`);
}
const cx = await api('POST', `/api/orgs/${orgA.id}/events/${E.E1c.ev.id}/cancel`, { token: ownerA.token });
if (cx.status !== 200) throw new Error(`cancel E1c: ${cx.status}`);

// Expected figures per event, from the orders and tickets as the owner reads them.
async function expected(keys, ownerToken) {
  const out = { gross_cents: 0, refunded_cents: 0, fees_cents: 0, tax_cents: 0, orderIds: new Set() };
  for (const k of keys) {
    for (const o of E[k].orders) {
      const d = await api('GET', `/api/orders/${o.order.id}`, { token: ownerToken });
      out.orderIds.add(o.order.id);
      out.gross_cents += d.body.order.total_cents;
      out.fees_cents += d.body.order.fees_cents;
      out.tax_cents += d.body.order.tax_cents;
      for (const t of d.body.tickets) {
        if (t.status !== 'void') continue;
        out.refunded_cents += t.refunded_cents;
        const feeBack = t.refunded_cents - t.price_paid_cents - t.tax_cents;
        out.fees_cents -= feeBack;
        out.tax_cents -= t.tax_cents;
      }
    }
  }
  out.net_cents = out.gross_cents - out.refunded_cents;
  return out;
}

function compare(label, led, exp) {
  r.check(`${label}: ledger 200`, led.status === 200, `status ${led.status}`);
  if (led.status !== 200) return;
  const s = led.summary;
  for (const k of ['gross_cents', 'refunded_cents', 'net_cents', 'fees_cents', 'tax_cents']) {
    r.check(`${label}: summary.${k}`, s[k] === exp[k], `got ${s[k]} expected ${exp[k]}`);
  }
  const foreign = led.items.filter((i) => !exp.orderIds.has(i.order_id));
  r.check(`${label}: no entries of other events/teams/orgs`, foreign.length === 0, `${foreign.length} foreign of ${led.items.length}`);
  const gross = led.items.filter((i) => i.type === 'payment').reduce((a, i) => a + i.amount_cents, 0);
  const refunded = led.items.filter((i) => i.type === 'refund').reduce((a, i) => a + i.amount_cents, 0);
  r.check(`${label}: summary covers exactly the listed entries`, gross === s.gross_cents && refunded === s.refunded_cents, `listed ${gross}/${refunded}`);
  r.check(`${label}: no summary value negative`, Object.values(s).every((v) => v >= 0), JSON.stringify(s));
}

compare('owner A', await readLedger(ownerA.token, orgA.id), await expected(['E1', 'E1c', 'E2', 'E0'], ownerA.token));
compare('lead of T1 (E1 + E1c)', await readLedger(lead1.token, orgA.id), await expected(['E1', 'E1c'], ownerA.token));
compare('lead of T1c (E1c only)', await readLedger(leadC.token, orgA.id), await expected(['E1c'], ownerA.token));
compare('lead of T2 (E2 only)', await readLedger(lead2.token, orgA.id), await expected(['E2'], ownerA.token));
compare('owner B (own org only)', await readLedger(ownerB.token, orgB.id), await expected(['EB'], ownerB.token));

const m = await api('GET', `/api/orgs/${orgA.id}/ledger`, { token: member1.token });
r.check('member (not lead) of T1: no ledger (403)', m.status === 403, `status ${m.status} ${m.body?.error?.code ?? ''}`);
const st = await api('GET', `/api/orgs/${orgA.id}/ledger`, { token: staff.token });
r.check('staff in no team: no ledger (403)', st.status === 403, `status ${st.status}`);
const xb = await api('GET', `/api/orgs/${orgA.id}/ledger`, { token: ownerB.token });
r.check('owner of org B on org A ledger: 404', xb.status === 404 && !xb.text.includes('summary'), `status ${xb.status}`);
const xl = await api('GET', `/api/orgs/${orgB.id}/ledger`, { token: lead1.token });
r.check('lead of org A on org B ledger: 404', xl.status === 404, `status ${xl.status}`);
const xbuyer = await api('GET', `/api/orgs/${orgA.id}/ledger`, { token: buyer.token });
r.check('buyer on org A ledger: 404', xbuyer.status === 404, `status ${xbuyer.status}`);

// A lead removed from the team loses the ledger at once.
await api('DELETE', `/api/orgs/${orgA.id}/teams/${t2.id}/members/${lead2.id}`, { token: ownerA.token });
const gone = await api('GET', `/api/orgs/${orgA.id}/ledger`, { token: lead2.token });
// Now staff in no team, who leads nothing: the ledger is owner and lead only (Addendum A rule 5), so 403 forbidden, no entries and no summary.
r.check('lead removed from last team: no ledger (403 forbidden)', gone.status === 403 && gone.body?.error?.code === 'forbidden' && !('items' in (gone.body ?? {})) && !gone.text.includes('summary'), `status ${gone.status} ${gone.body?.error?.code ?? ''}`);

// A lead's refund of another team's order is refused.
const o2 = E.E2.orders[0];
const cross = await refund(lead1, orgA.id, o2.order.id, [o2.tickets[0].id]);
r.check('lead of T1 refunds an E2 (T2) order: 404', cross.status === 404, `status ${cross.status}`);
const o0 = E.E0.orders[0];
const noTeam = await refund(lead1, orgA.id, o0.order.id, [o0.tickets[0].id]);
r.check('lead of T1 refunds an E0 (no team) order: 403', noTeam.status === 403, `status ${noTeam.status}`);

r.finish();
