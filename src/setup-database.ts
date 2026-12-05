import { Client } from 'pg';
import { readSecret } from './config';
import { grantRuntimeRole, runMigrations } from './db/migrate';
import { describeError } from './shared/safe-error';

// The one-shot `migrate` service: `node dist/setup-database.js`.
// It connects as the role that owns the schema, applies the migrations, and
// creates the less powerful role the API runs with. The API itself never
// has the owner's password.

function log(details: object, message: string): void {
  console.log(JSON.stringify({ level: 30, time: Date.now(), ...details, msg: message }));
}

async function connectAsOwner(timeoutMs = 120_000): Promise<Client> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = new Client({
      host: process.env.DB_HOST || '127.0.0.1',
      port: Number(process.env.DB_PORT || 5432),
      database: process.env.DB_NAME || 'gatehouse',
      user: process.env.DB_OWNER_USER || 'gatehouse',
      password: readSecret('DB_OWNER_PASSWORD'),
      application_name: 'gatehouse-migrate',
    });
    // A lost connection rejects the statement in progress; it must not also
    // end the process through an 'error' event with no listener.
    client.on('error', () => undefined);
    try {
      await client.connect();
      return client;
    } catch (err) {
      await client.end().catch(() => undefined);
      if (Date.now() > deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

async function main(): Promise<void> {
  const runtimeRole = process.env.DB_USER || 'gatehouse_app';
  const runtimePassword = readSecret('DB_PASSWORD');
  const client = await connectAsOwner();
  try {
    await runMigrations(client, { info: log });
    await grantRuntimeRole(client, runtimeRole, runtimePassword);
    log({ role: runtimeRole }, 'database ready');
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(JSON.stringify({ level: 60, msg: 'database setup failed', error: describeError(err) }));
  process.exit(1);
});
