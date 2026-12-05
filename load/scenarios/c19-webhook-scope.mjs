// C19: webhook scope. A lead's webhook (ticket.checked_in) while check-ins of
// an event in the lead's team fire, and the owner removes the lead from the
// team and adds them back, four times. A check-in that ran wholly inside a time
// the lead led the team must be delivered; one wholly inside a time they did
// not must not be; one that overlaps a change may go either way.
// Needs the stack started with WEBHOOK_ALLOWED_HOSTS=host.docker.internal.
import { createServer } from 'node:http';
import { api, createEvent, createOrg, createTicketType, importComps, publish, registerUsers, requireRoutes, runRounds, sleep } from '../lib.mjs';
import { TEAM_ROUTES, addOrgUsers, addTeamMember, createTeam, mustAddTeamMember, removeTeamMember, setEventTeam } from '../teams-lib.mjs';

const ID = 'C19';
const HOST = process.env.WEBHOOK_TEST_HOST || 'host.docker.internal';
await requireRoutes(ID, [...TEAM_ROUTES, ['POST', '/api/orgs/00000000-0000-4000-8000-000000000000/webhooks']]);

const received = [];
const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => { received.push({ path: req.url, body: Buffer.concat(chunks).toString('utf8') }); res.writeHead(200).end('ok'); });
});
await new Promise((r) => server.listen(0, '0.0.0.0', r));
const port = server.address().port;
const [owner] = await registerUsers(1);

await runRounds(ID, async (n) => {
  const org = await createOrg(owner.token);
  const team = await createTeam(owner.token, org.id, 'Toronto Programming');
  const [lead] = await addOrgUsers(owner.token, org.id, 1);
  await mustAddTeamMember(owner.token, org.id, team.id, lead.id, 'lead');
  const hook = await api('POST', `/api/orgs/${org.id}/webhooks`, { token: lead.token, body: { url: `http://${HOST}:${port}/c19/${n}`, events: ['ticket.checked_in'] } });
  if (hook.status === 400) return { skip: `webhook to ${HOST} refused (${hook.text}); start the stack with WEBHOOK_ALLOWED_HOSTS=${HOST}` };
  if (hook.status !== 201) return { ok: false, repro: [`lead webhook: ${hook.status} ${hook.text}`] };
  const ev = await createEvent(owner.token, org.id);
  await setEventTeam(owner.token, org.id, ev.id, team.id);
  await createTicketType(owner.token, org.id, ev.id, { name: 'Door', quantity: 200, price_cents: 0 });
  await publish(owner.token, org.id, ev.id);
  const tickets = await importComps(owner.token, org.id, ev.id, 'Door', 120);

  // Membership timeline: led until the first removal starts.
  const t0 = Date.now();
  const changes = [];
  let done = false;
  const toggler = (async () => {
    for (let k = 0; k < 4; k++) {
      await sleep(250);
      const r = await removeTeamMember(owner.token, org.id, team.id, lead.id);
      changes.push({ to: 'out', from: r.startedAt, until: r.endedAt, status: r.status });
      await sleep(250);
      const a = await addTeamMember(owner.token, org.id, team.id, lead.id, 'lead');
      changes.push({ to: 'in', from: a.startedAt, until: a.endedAt, status: a.status });
    }
    done = true;
  })();
  const checkins = [];
  let i = 0;
  while (!done && i < tickets.length) {
    const t = tickets[i++];
    const r = await api('POST', `/api/orgs/${org.id}/events/${ev.id}/check-in`, { token: owner.token, body: { code: t.code } });
    if (r.status === 200) checkins.push({ id: t.id, from: r.startedAt, until: r.endedAt });
    await sleep(10);
  }
  await toggler;
  await sleep(6000);

  // The lead's state over a time span: 'in', 'out' or 'mixed'.
  const stateAt = (from, until) => {
    let state = 'in';
    for (const c of changes) {
      if (c.until <= from) state = c.to;
      else if (c.from < until) return 'mixed';
    }
    return state;
  };
  const got = new Set(received.filter((r) => r.path === `/c19/${n}`).map((r) => JSON.parse(r.body).data?.ticket?.id));
  const repro = [];
  let mustHave = 0;
  let mustNot = 0;
  for (const c of checkins) {
    const s = stateAt(c.from, c.until);
    if (s === 'in') { mustHave++; if (!got.has(c.id)) repro.push(`check-in of ticket ${c.id} at +${c.from - t0} ms, while the lead led the team, was not delivered to the lead's webhook`); }
    if (s === 'out') { mustNot++; if (got.has(c.id)) repro.push(`check-in of ticket ${c.id} at +${c.from - t0} ms, while the lead was out of the team, was delivered to the lead's webhook`); }
  }
  if (changes.some((c) => !(c.status === 204 || c.status === 201))) repro.push(`membership changes: ${JSON.stringify(changes.map((c) => c.status))}`);
  return { ok: !repro.length, numbers: { checkins: checkins.length, while_leading: mustHave, while_out: mustNot, delivered: got.size }, repro: repro.slice(0, 8) };
});
server.close();
