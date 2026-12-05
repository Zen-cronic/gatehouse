// C18: ledger balance per lead. 60 s of buying, paying and refunding across
// teams from 30 clients. Tree: Toronto > (Music > Jazz, Sports); one event in
// each team and one in no team; a lead on each team. Pass: for each lead,
// gross and refunded equal the payments and refunds of the events they lead
// (from the owner's entries and order list); the owner's totals equal the sum
// over all events and the ledger's own entries; no 5xx.
import { CARD_OK, createEvent, createOrg, createTicketType, ledger, listAll, order, pay, publish, refund, registerUsers, requireRoutes, runRounds, tally } from '../lib.mjs';
import { TEAM_ROUTES, addOrgUsers, createTeam, mustAddTeamMember, setEventTeam } from '../teams-lib.mjs';

const ID = 'C18';
const SECONDS = Number(process.env.C18_SECONDS || 60);
await requireRoutes(ID, [...TEAM_ROUTES, ['GET', '/api/orgs/00000000-0000-4000-8000-000000000000/ledger']]);
const [owner] = await registerUsers(1);
const buyers = await registerUsers(30, 10);
const pickOne = (l) => l[Math.floor(Math.random() * l.length)];

await runRounds(ID, async () => {
  const org = await createOrg(owner.token);
  const toronto = await createTeam(owner.token, org.id, 'Toronto Programming');
  const music = await createTeam(owner.token, org.id, 'Music Desk', toronto.id);
  const jazz = await createTeam(owner.token, org.id, 'Jazz Crew', music.id);
  const sports = await createTeam(owner.token, org.id, 'Sports Desk', toronto.id);
  const teams = { toronto, music, jazz, sports, none: null };
  const leadUsers = await addOrgUsers(owner.token, org.id, 4);
  const leads = { toronto: leadUsers[0], music: leadUsers[1], jazz: leadUsers[2], sports: leadUsers[3] };
  for (const k of Object.keys(leads)) await mustAddTeamMember(owner.token, org.id, teams[k].id, leads[k].id, 'lead');
  const subtree = { toronto: ['toronto', 'music', 'jazz', 'sports'], music: ['music', 'jazz'], jazz: ['jazz'], sports: ['sports'] };
  const events = {};
  for (const [k, team] of Object.entries(teams)) {
    const ev = await createEvent(owner.token, org.id);
    if (team) await setEventTeam(owner.token, org.id, ev.id, team.id);
    const tt = await createTicketType(owner.token, org.id, ev.id, { quantity: 100000, price_cents: 1500 + Object.keys(teams).indexOf(k) * 700, max_per_order: 3 });
    await publish(owner.token, org.id, ev.id);
    events[k] = { id: ev.id, tt: tt.id };
  }
  const paidTickets = [];
  const responses = [];
  const deadline = Date.now() + SECONDS * 1000;
  await Promise.all(buyers.map(async (b) => {
    while (Date.now() < deadline) {
      const key = pickOne(Object.keys(events));
      const o = await order(b.token, events[key].id, [{ ticket_type_id: events[key].tt, quantity: 1 + Math.floor(Math.random() * 3) }]);
      responses.push(o);
      if (o.status !== 201) continue;
      const p = await pay(b.token, o.body.order.id, CARD_OK);
      responses.push(p);
      if (p.status === 200) for (const t of p.body.tickets) paidTickets.push({ key, order: o.body.order.id, ticket: t.id });
      if (paidTickets.length && Math.random() < 0.35) {
        const t = paidTickets.splice(Math.floor(Math.random() * paidTickets.length), 1)[0];
        // Refund as a lead of the event's team (any lead above it too) when it has one, else as the owner.
        const leadKeys = Object.keys(subtree).filter((l) => subtree[l].includes(t.key));
        const by = leadKeys.length && Math.random() < 0.7 ? leads[pickOne(leadKeys)] : owner;
        responses.push(await refund(by.token, org.id, t.order, [t.ticket]));
      }
    }
  }));
  const repro = [];
  const ownerView = await ledger(owner.token, org.id);
  const orders = await listAll(owner.token, `/api/orgs/${org.id}/orders`);
  const eventOf = new Map(orders.map((o) => [o.id, Object.keys(events).find((k) => events[k].id === o.event_id)]));
  const per = {};
  for (const e of ownerView.entries) {
    const k = eventOf.get(e.order_id);
    per[k] = per[k] || { gross: 0, refunded: 0 };
    per[k][e.type === 'payment' ? 'gross' : 'refunded'] += e.amount_cents;
  }
  const sum = (keys) => keys.reduce((s, k) => ({ gross: s.gross + (per[k]?.gross || 0), refunded: s.refunded + (per[k]?.refunded || 0) }), { gross: 0, refunded: 0 });
  const all = sum(Object.keys(events));
  if (ownerView.summary.gross_cents !== all.gross || ownerView.summary.refunded_cents !== all.refunded || ownerView.summary.net_cents !== all.gross - all.refunded) repro.push(`owner summary ${JSON.stringify(ownerView.summary)}, entries give gross ${all.gross}, refunded ${all.refunded}`);
  for (const [k, lead] of Object.entries(leads)) {
    const want = sum(subtree[k]);
    const got = await ledger(lead.token, org.id);
    if (got.summary.gross_cents !== want.gross || got.summary.refunded_cents !== want.refunded) repro.push(`lead of ${k}: summary ${JSON.stringify(got.summary)}, expected gross ${want.gross}, refunded ${want.refunded} (events ${subtree[k].join(', ')})`);
    const foreign = got.entries.filter((e) => !subtree[k].includes(eventOf.get(e.order_id)));
    if (foreign.length) repro.push(`lead of ${k} sees ${foreign.length} entries of events they do not lead`);
  }
  const bad = responses.filter((r) => r && (r.status >= 500 || r.status === 0));
  if (bad.length) repro.push(`${bad.length} 5xx, e.g. ${bad[0].method} ${bad[0].path} -> ${bad[0].status} ${bad[0].text.slice(0, 200)}`);
  return { ok: !repro.length, numbers: { requests: responses.length, gross_cents: ownerView.summary.gross_cents, refunded_cents: ownerView.summary.refunded_cents, responses: tally(responses.filter(Boolean)) }, repro: repro.slice(0, 10) };
}, { rounds: Number(process.env.C18_ROUNDS || process.env.ROUNDS || 10) });
