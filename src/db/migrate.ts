import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Client } from 'pg';
import { getPool } from './pool';

// Migrations are plain SQL files named NNNN_description.sql in /migrations.
// Each runs once, in its own transaction, in order of its number. A file with
// a lower number than one already applied still runs (module builders own
// separate number ranges). An advisory lock makes concurrent starts safe.
//
// Two database roles are involved. The owner role runs the migrations and
// owns every table; only the one-shot `migrate` service connects with it.
// The API connects with the runtime role, which owns nothing, is not a
// superuser and holds only the table privileges granted below. It can
// therefore not alter the schema or switch off a trigger, such as the one
// that keeps the ledger append-only.

const MIGRATION_LOCK_KEY = 4_815_162_342;
const FILE_PATTERN = /^(\d{4})_[a-z0-9_]+\.sql$/;
const ROLE_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export interface MigrationLog {
  info(details: object, message: string): void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function migrationsDir(): string {
  return process.env.MIGRATIONS_DIR || path.join(__dirname, '..', '..', 'migrations');
}

function migrationFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => FILE_PATTERN.test(name))
    .sort();
}

/** Applies every migration that has not run yet. `client` is connected as the owner role. */
export async function runMigrations(client: Client, log: MigrationLog, dir = migrationsDir()): Promise<void> {
  await client.query('SET statement_timeout = 0');
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version integer PRIMARY KEY,
        name text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const applied = new Set(
      (await client.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map((row) => row.version),
    );
    for (const name of migrationFiles(dir)) {
      const version = Number(name.slice(0, 4));
      if (applied.has(version)) continue;
      const sql = readFileSync(path.join(dir, name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [version, name]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        // The database's own message is not repeated here: it can quote
        // data, and this error is logged. The code and position locate the fault.
        const { code, position } = err as { code?: string; position?: string };
        throw new Error(
          `Migration ${name} failed: database error ${code ?? 'unknown'}${position ? ` at character ${position}` : ''}`,
          { cause: err },
        );
      }
      log.info({ migration: name }, 'migration applied');
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
  }
}

/**
 * Creates or updates the role the API connects with, and sets exactly the
 * privileges it needs. Runs after every migration run, so tables added by a
 * new migration are covered. `client` is connected as the owner role.
 */
export async function grantRuntimeRole(client: Client, role: string, password: string): Promise<void> {
  if (!ROLE_NAME_PATTERN.test(role)) throw new Error('The runtime database role has an invalid name');
  const name = client.escapeIdentifier(role);
  const attributes = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS';
  const database = client.escapeIdentifier(
    (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '',
  );
  const exists = (await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount === 1;
  // A role statement takes no parameters, so the password is quoted as a literal.
  await client.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${name} ${attributes} PASSWORD ${client.escapeLiteral(password)}`);
  await client.query('BEGIN');
  try {
    // Nobody but the owner creates objects, and only the runtime role connects.
    await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await client.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
    await client.query(`GRANT CONNECT ON DATABASE ${database} TO ${name}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${name}`);
    // Rows only: no TRUNCATE, no REFERENCES, no TRIGGER, and no ownership.
    await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${name}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${name}`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${name}`);
    // The ledger is append-only: the runtime role may add and read entries, nothing else.
    await client.query(`REVOKE UPDATE, DELETE ON ledger_entries FROM ${name}`);
    // The API reads which migrations ran, and never writes that table.
    await client.query(`REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM ${name}`);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/** Waits until the database accepts the API's connections (it may still be starting). */
export async function waitForDatabase(timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await getPool().query('SELECT 1');
      return;
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await sleep(500);
    }
  }
}

/**
 * Refuses to run with too much power: the API's role must not be a
 * superuser, must not be able to create roles or bypass row security, and
 * must not own a table.
 */
export async function assertRuntimeRole(): Promise<void> {
  const result = await getPool().query<{ powerful: boolean; owns_tables: boolean }>(`
    SELECT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication) AS powerful,
           EXISTS (
             SELECT 1
               FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public' AND c.relowner = r.oid
           ) AS owns_tables
      FROM pg_roles r
     WHERE r.rolname = current_user`);
  const role = result.rows[0];
  if (!role || role.powerful || role.owns_tables) {
    throw new Error('The API must connect to the database as a role that is not a superuser and owns no tables');
  }
}

/** Waits until every migration shipped with this build has been applied by the `migrate` service. */
export async function waitForMigrations(timeoutMs = 120_000, dir = migrationsDir()): Promise<void> {
  const wanted = migrationFiles(dir).map((name) => Number(name.slice(0, 4)));
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let missing = wanted.length;
    try {
      const rows = (await getPool().query<{ version: number }>('SELECT version FROM schema_migrations')).rows;
      const applied = new Set(rows.map((row) => row.version));
      missing = wanted.filter((version) => !applied.has(version)).length;
    } catch (err) {
      // The table does not exist until the first migration run.
      if (Date.now() > deadline) throw err;
    }
    if (missing === 0) return;
    if (Date.now() > deadline) throw new Error(`${missing} database migrations have not been applied`);
    await sleep(500);
  }
}
