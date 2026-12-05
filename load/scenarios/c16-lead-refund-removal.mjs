// C16: a lead refunds orders of an event they lead while an owner removes them
// from the team. Pass: every refund that answered 201 began before the removal
// answered; none began after it; the ledger balances (refund entries per order
// equal its void tickets, summary equals the entries); no 5xx.
import { api, buy, createEvent, createOrg, createTicketType, ledger, listAll, publish, refund, registerUsers, requireRoutes, runRounds, sleep, tally } from '../lib.mjs';
import { TEAM_ROUTES, addOrgUsers, createTeam, mustAddTeamMember, removeTeamMember } from '../teams-lib.mjs';

const ID = 'C16';
await requireRoutes(ID, [...TEAM_ROUTES, ['GET', '/api/orgs/00000000-0000-4000-8000-000000000000/ledger']]);
const [owner] = await registerUsers(1);
const buyers = await registerUsers(20, 10);

await runRounds(ID, async () => {
  const org = await createOrg(owner.token);
  const team = await createTeam(owner.token, org.id, 'Toronto Programming');
  const [lead] = await addOrgUsers(owner.token, org.id, 1);
  await mustAddTeamMember(owner.token, org.id, team.id, lead.id, 'lead');
  const ev = await createEvent(owner.token, org.id);
  await api('PATCH', `/api/orgs/${org.id}/events/${ev.id}`, { token: owner.token, body: { team_id: team.id } });
  const tt = await createTicketType(owner.token, org.id, ev.id, { quantity: 100, price_cents: 4200 });
  await publish(owner.token, org.id, ev.id);
  const paid = await Promise.all(buyers.map((b) => buy(b.token, ev.id, tt.id, 1)));
  // Refunds every 5 ms; the removal goes out after the fourth.
  const refunds = [];
  let removal;
  for (let i = 0; i < paid.length; i++) {
    refunds.push(refund(lead.token, org.id, paid[i].order.id, [paid[i].tickets[0].id]));
    if (i === 3) removal = removeTeamMember(owner.token, org.id, team.id, lead.id);
    await sleep(5);
  }
  const rs = await Promise.all(refunds);
  const rm = await removal;
  const repro = [];
  if (rm.status !== 204) repro.push(`removal answered ${rm.status} ${rm.text}`);
  const late = rs.filter((r) => r.status === 201 && r.startedAt > rm.endedAt);
  if (late.length) repro.push(`${late.length} refunds that began after the removal answered still got 201, e.g. began ${late[0].startedAt - rm.endedAt} ms after; removal answered at +${rm.endedAt - rs[0].startedAt} ms`);
  const after = await refund(lead.token, org.id, paid[paid.length - 1].order.id, [paid[paid.length - 1].tickets[0].id]);
  if (after.status !== 403) repro.push(`a refund by the removed lead after everything settled answered ${after.status} ${after.text.slice(0, 200)} (expected 403)`);
  const { entries, summary } = await ledger(owner.token, org.id);
  const orders = await listAll(owner.token, `/api/orgs/${org.id}/orders`);
  let refundedExpected = 0;
  for (const o of orders) {
    const d = await api('GET', `/api/orders/${o.id}`, { token: owner.token });
    const voided = (d.body?.tickets || []).filter((t) => t.status === 'void').reduce((s, t) => s + t.price_cents, 0);
    refundedExpected += voided;
    const entered = entries.filter((e) => e.order_id === o.id && e.type === 'refund').reduce((s, e) => s + e.amount_cents, 0);
    if (entered !== voided) repro.push(`order ${o.id}: refund entries ${entered}, void tickets ${voided}`);
  }
  if (summary.refunded_cents !== refundedExpected) repro.push(`summary refunded ${summary.refunded_cents}, void tickets ${refundedExpected}`);
  if (rs.some((r) => r.status >= 500 || r.status === 0)) repro.push(`5xx among refunds: ${JSON.stringify(tally(rs))}`);
  return { ok: !repro.length, numbers: { refunds: tally(rs), refund_201: rs.filter((r) => r.status === 201).length }, repro };
});
