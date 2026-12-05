import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { getPool } from './pool';

// Migrations are plain SQL files named NNNN_description.sql in /migrations.
// Each runs once, in its own transaction, in order of its number. A file with
// a lower number than one already applied still runs (module builders own
// separate number ranges). An advisory lock makes concurrent starts safe.

const MIGRATION_LOCK_KEY = 4_815_162_342;
const FILE_PATTERN = /^(\d{4})_[a-z0-9_]+\.sql$/;

export interface MigrationLog {
  info(details: object, message: string): void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Waits until the database accepts connections (it may still be starting). */
export async function waitForDatabase(timeoutMs = 45_000): Promise<void> {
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

export function migrationsDir(): string {
  return process.env.MIGRATIONS_DIR || path.join(__dirname, '..', '..', 'migrations');
}

export async function runMigrations(log: MigrationLog, dir = migrationsDir()): Promise<void> {
  const files = readdirSync(dir)
    .filter((name) => FILE_PATTERN.test(name))
    .sort();
  const client = await getPool().connect();
  try {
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
      for (const name of files) {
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
  } finally {
    await client.query('RESET statement_timeout').catch(() => undefined);
    client.release();
  }
}
