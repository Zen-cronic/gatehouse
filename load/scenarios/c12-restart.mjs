// C12: `docker compose restart` of the probe stack during the C8 mixed run.
// Pass: health answers within 60 s; no paid order is lost; the ledger still
// balances (the same read-back as C8); the API process is never restarted by
// a crash (its RestartCount is unchanged; a deliberate restart does not count);
// no 5xx outside the outage window. The outage window runs from the restart
// command to 3 s after health answers again; requests that get no answer or a
// 5xx inside it are counted and reported, not failed (lead's ruling 13:20).
import { execFileSync } from 'node:child_process';
import { COMPOSE_PROJECT, composeAsync, requireRoutes, runRounds, sleep, waitHealthy } from '../lib.mjs';
import { runMixed } from './mixed-money.mjs';

const ID = 'C12';
const restartCount = () => execFileSync('docker', ['inspect', '-f', '{{.RestartCount}}', `${COMPOSE_PROJECT}-api-1`], { encoding: 'utf8' }).trim();
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`], ['POST', `/api/orders/${ZERO}/pay`], ['POST', `/api/orgs/${ZERO}/orders/${ZERO}/refunds`], ['GET', `/api/orgs/${ZERO}/ledger`], ['GET', `/api/orgs/${ZERO}/orders`]]);

await runRounds(ID, async () => {
  const countBefore = restartCount();
  const { repro, numbers, duringResult } = await runMixed({
    seconds: 60,
    clients: 30,
    during: async () => {
      await sleep(15000);
      const started = Date.now();
      try { await composeAsync(['restart']); } catch (err) { return { error: String(err.stderr || err) }; }
      const healthyAfter = await waitHealthy(60000);
      return { restart_ms: Date.now() - started, healthy_ms: healthyAfter, outage: { from: started, to: Date.now() + 3000 } };
    },
  });
  if (duringResult?.error) repro.push(`docker compose -p ${COMPOSE_PROJECT} restart failed: ${duringResult.error}`);
  const countAfter = restartCount();
  if (countAfter !== countBefore) repro.push(`the API container was restarted by a crash: RestartCount ${countBefore} to ${countAfter}`);
  if (duringResult && !duringResult.error && duringResult.healthy_ms === null) repro.push('health did not answer within 60 s of the restart');
  return { ok: !repro.length, numbers: { ...numbers, restart_total_ms: duringResult?.restart_ms ?? -1 }, repro: repro.slice(0, 12) };
}, { rounds: Number(process.env.C12_ROUNDS || process.env.ROUNDS || 10) });
