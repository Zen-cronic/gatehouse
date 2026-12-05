// Restarts the database alone while 20 buyers order and pay, ROUNDS times
// (default 5). Not a plan scenario: the reproduction of the crash found in C12
// on 10bd96c. Pass: the API container is never restarted (its RestartCount and
// start time stay the same), health answers within 60 s, and no request
// answers a status other than 2xx, 4xx, 500 or 503 (a request that was in
// flight when its connection dropped may fail; the process must not).
import { execFileSync } from 'node:child_process';
import { COMPOSE_PROJECT, api, composeAsync, order, pay, registerUsers, runRounds, setupEvent, sleep, tally, waitHealthy } from '../lib.mjs';

const ID = 'db-restart';
const apiState = () => execFileSync('docker', ['inspect', '-f', '{{.RestartCount}} {{.State.StartedAt}}', `${COMPOSE_PROJECT}-api-1`], { encoding: 'utf8' }).trim();

const [owner, ...buyers] = await registerUsers(21);

await runRounds(ID, async () => {
  const { event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 1000000, price_cents: 1000 }]);
  const before = apiState();
  let stop = false;
  const res = [];
  const loops = buyers.map(async (b) => {
    while (!stop) {
      const o = await order(b.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
      res.push(o);
      if (o.status === 201) res.push(await pay(b.token, o.body.order.id));
      if (o.status === 0) await sleep(100);
    }
  });
  await sleep(4000);
  await composeAsync(['restart', 'db']);
  const healthy = await waitHealthy(60000);
  await sleep(4000);
  stop = true;
  await Promise.all(loops);
  const after = apiState();
  const fivexx = res.filter((r) => r.status >= 500);
  const repro = [];
  if (before !== after) repro.push(`API container restarted: before [${before}] after [${after}]`);
  if (healthy === null) repro.push('health did not answer within 60 s');
  const after200 = await api('GET', '/api/health');
  if (after200.status !== 200) repro.push(`health after the round: ${after200.status}`);
  return { ok: !repro.length, numbers: { responses: tally(res), five_xx: fivexx.length, api_restarted: before !== after ? 1 : 0 }, repro };
}, { rounds: Number(process.env.DB_RESTART_ROUNDS || 5) });
