// C17: an owner moves events between two teams while their leads read the
// ledger and the order list. Four events with one paid order each, at prices
// 1,000, 2,000, 4,000 and 8,000 cents, so any set of events has its own total.
// Pass: every ledger response is one moment in time: its summary equals its
// own entries, and the set of events in it is one the lead actually led at
// some point of the round; the order list holds only orders of events in one
// of those states; no 5xx.
import { api, buy, createOrg, createTicketType, publish, registerUsers, requireRoutes, runRounds, createEvent, tally } from '../lib.mjs';
import { TEAM_ROUTES, addOrgUsers, createTeam, mustAddTeamMember, setEventTeam } from '../teams-lib.mjs';

const ID = 'C17';
await requireRoutes(ID, [...TEAM_ROUTES, ['GET', '/api/orgs/00000000-0000-4000-8000-000000000000/ledger']]);
const [owner, buyer] = await registerUsers(2);
const PRICES = [1000, 2000, 4000, 8000];

await runRounds(ID, async () => {
  const org = await createOrg(owner.token);
  const a = await createTeam(owner.token, org.id, 'Toronto Programming');
  const b = await createTeam(owner.token, org.id, 'Ottawa Programming');
  const [la, lb] = await addOrgUsers(owner.token, org.id, 2);
  await mustAddTeamMember(owner.token, org.id, a.id, la.id, 'lead');
  await mustAddTeamMember(owner.token, org.id, b.id, lb.id, 'lead');
  const events = [];
  for (let i = 0; i < 4; i++) {
    const ev = await createEvent(owner.token, org.id);
    await setEventTeam(owner.token, org.id, ev.id, i % 2 ? b.id : a.id);
    const tt = await createTicketType(owner.token, org.id, ev.id, { quantity: 10, price_cents: PRICES[i] });
    await publish(owner.token, org.id, ev.id);
    const bought = await buy(buyer.token, ev.id, tt.id, 1);
    events.push({ id: ev.id, order: bought.order.id, team: i % 2 ? 'b' : 'a' });
  }
  const orderEvent = new Map(events.map((e) => [e.order, e.id]));
  const stateOf = (team) => events.filter((e) => e.team === team).map((e) => e.id).sort().join(',');
  const states = { a: new Set([stateOf('a')]), b: new Set([stateOf('b')]) };
  let stop = false;
  const mover = (async () => {
    for (let k = 0; k < 30; k++) {
      const e = events[k % 4];
      const to = e.team === 'a' ? 'b' : 'a';
      const r = await setEventTeam(owner.token, org.id, e.id, to === 'a' ? a.id : b.id);
      if (r.status === 200) e.team = to;
      states.a.add(stateOf('a'));
      states.b.add(stateOf('b'));
    }
    stop = true;
  })();
  const reads = [];
  const reader = async (lead, key) => {
    while (!stop) {
      reads.push({ key, res: await api('GET', `/api/orgs/${org.id}/ledger`, { token: lead.token }) });
      reads.push({ key, res: await api('GET', `/api/orgs/${org.id}/orders`, { token: lead.token }), orders: true });
    }
  };
  await Promise.all([mover, reader(la, 'a'), reader(la, 'a'), reader(lb, 'b'), reader(lb, 'b')]);
  const repro = [];
  for (const { key, res, orders } of reads) {
    if (res.status !== 200) { repro.push(`${res.method} ${res.path} as lead ${key}: ${res.status} ${res.text.slice(0, 200)}`); continue; }
    const items = res.body.items;
    const set = [...new Set(items.map((x) => orderEvent.get(orders ? x.id : x.order_id)))].sort().join(',');
    if (!orders) {
      const sum = items.filter((x) => x.type === 'payment').reduce((s, x) => s + x.amount_cents, 0);
      if (res.body.summary.gross_cents !== sum) repro.push(`ledger as lead ${key}: summary gross ${res.body.summary.gross_cents} but its entries total ${sum}`);
    }
    if (!states[key].has(set)) repro.push(`${orders ? 'order list' : 'ledger'} as lead ${key} shows events {${set}}, a set that lead never led in this round`);
  }
  return { ok: !repro.length, numbers: { reads: reads.length, responses: tally(reads.map((r) => r.res)) }, repro: repro.slice(0, 8) };
});
