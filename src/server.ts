import type { FastifyInstance } from 'fastify';
import { getConfig } from './config';
import { assertRuntimeRole, waitForDatabase, waitForMigrations } from './db/migrate';
import { closePool } from './db/pool';
import { buildApp } from './http/app';
import { registerHealth } from './http/health';
import { prepare as prepareAuth, register as registerAuth } from './modules/auth';
import { register as registerDoor } from './modules/door';
import { register as registerEvents } from './modules/events';
import { register as registerOrders } from './modules/orders';
import { register as registerOrgs } from './modules/orgs';
import { register as registerPromo } from './modules/promo';
import { register as registerRefunds } from './modules/refunds';
import { register as registerSeats } from './modules/seats';
import { register as registerTeams } from './modules/teams';
import { register as registerTransfers } from './modules/transfers';
import { register as registerWebhooks } from './modules/webhooks';
import { startLoops, stopLoops } from './shared/loops';
import { FaultBudget } from './shared/process-faults';
import { describeError } from './shared/safe-error';

// Start order: read config, wait for the database and for the migrations
// (the one-shot `migrate` service applies them), check that this process
// runs with the limited database role, add the routes, listen, then start
// the background loops. /api/health answers only
// once all of that is done.

function registerModules(app: FastifyInstance): void {
  registerHealth(app);
  registerAuth(app);
  registerOrgs(app);
  registerEvents(app);
  registerOrders(app);
  registerRefunds(app);
  registerSeats(app);
  registerDoor(app);
  registerWebhooks(app);
  registerTeams(app);
  registerTransfers(app);
  registerPromo(app);
}

async function main(): Promise<void> {
  const config = getConfig();
  const app = buildApp();

  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 9_000);
    force.unref();
    void (async () => {
      try {
        await app.close();
        await stopLoops();
        await closePool();
      } catch (err) {
        app.log.error({ error: describeError(err) }, 'shutdown failed');
        process.exitCode = 1;
      }
      process.exit();
    })();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // An error that escapes every handler is logged and the process carries
  // on; only a storm of them ends it (see process-faults.ts).
  const faults = new FaultBudget();
  const escaped = (kind: string) => (reason: unknown): void => {
    app.log.error({ error: describeError(reason) }, kind);
    if (faults.record()) shutdown('too many escaped errors');
  };
  process.on('unhandledRejection', escaped('unhandled promise rejection'));
  process.on('uncaughtException', escaped('uncaught exception'));

  await waitForDatabase();
  await assertRuntimeRole();
  await waitForMigrations();
  await prepareAuth();
  registerModules(app);
  await app.listen({ port: config.port, host: config.host });
  startLoops(app.log);
}

main().catch((err: unknown) => {
  // The logger may not exist yet; write one safe line and exit non-zero.
  console.error(JSON.stringify({ level: 'fatal', msg: 'startup failed', error: describeError(err) }));
  process.exit(1);
});
