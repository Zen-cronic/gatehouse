// C6: double check-in. 20 check-ins of one code at once.
// Pass: one 200, the rest 409 already_checked_in; one ticket.checked_in event.
// The ticket is a comp from the CSV import, so no order route is needed. The
// event count is read from a webhook whose host never resolves: it is accepted
// at registration and blocked at delivery (D40), so each logical delivery
// shows up as attempts carrying its event id, and no request leaves the machine.
import { api, code, createOrg, importComps, listAll, registerUsers, requireRoutes, routeExists, runRounds, setupEvent, sleep, tally, together } from '../lib.mjs';

const ID = 'C6';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/orgs/${ZERO}/events/${ZERO}/check-in`], ['POST', `/api/orgs/${ZERO}/events/${ZERO}/attendees/import`]]);
const webhooks = await routeExists('POST', `/api/orgs/${ZERO}/webhooks`);

const [owner] = await registerUsers(1);

await runRounds(ID, async () => {
  owner.org = await createOrg(owner.token);
  const repro = [];
  let webhookId = null;
  if (webhooks) {
    const hook = await api('POST', `/api/orgs/${owner.org.id}/webhooks`, { token: owner.token, body: { url: 'http://gatehouse-receiver.invalid/hook', events: ['ticket.checked_in'] } });
    if (hook.status === 201) webhookId = hook.body.webhook.id;
    else repro.push(`webhook registration: ${hook.status} ${hook.text}`);
  }
  const { org, event } = await setupEvent(owner, [{ name: 'Door', quantity: 50, price_cents: 0 }]);
  const [ticket] = await importComps(owner.token, org.id, event.id, 'Door', 1);
  const res = await together(Array.from({ length: 20 }, () => () => api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, { token: owner.token, body: { code: ticket.code } })));
  const ok = res.filter((r) => r.status === 200).length;
  const dup = res.filter((r) => r.status === 409 && code(r) === 'already_checked_in').length;
  if (ok !== 1 || dup !== 19) repro.push(`20 x POST /api/orgs/${org.id}/events/${event.id}/check-in {"code":"<comp ticket code>"} at once: ${JSON.stringify(tally(res))}`);
  let events = null;
  if (webhookId) {
    const deadline = Date.now() + 8000;
    let attempts = [];
    while (Date.now() < deadline) {
      attempts = await listAll(owner.token, `/api/orgs/${org.id}/webhooks/${webhookId}/deliveries`);
      if (attempts.length) break;
      await sleep(300);
    }
    await sleep(1000);
    attempts = await listAll(owner.token, `/api/orgs/${org.id}/webhooks/${webhookId}/deliveries`);
    events = new Set(attempts.filter((a) => a.event_type === 'ticket.checked_in').map((a) => a.event_id)).size;
    if (events !== 1) repro.push(`ticket.checked_in events seen by the org's webhook: ${events} (expected 1); attempts ${JSON.stringify(attempts.slice(0, 5))}`);
  }
  return {
    ok: !repro.length,
    numbers: { checkin_200: ok, already_409: dup, checked_in_events: events ?? 0 },
    repro,
    note: webhookId ? undefined : 'webhook routes not built: the one-event check was not run',
  };
});
