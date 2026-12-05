import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

// All configuration comes from the environment (set in docker-compose.yml).
// Secrets are read from files that the compose `init` service generates, or
// from a plain environment variable when the app runs outside compose.

export interface Config {
  port: number;
  host: string;
  /** How long a pending order holds its stock, in seconds (ORDER_HOLD_SECONDS). */
  orderHoldSeconds: number;
  /** Base delay of the webhook retry backoff, in seconds; may be a decimal (WEBHOOK_RETRY_BASE_SECONDS). */
  webhookRetryBaseSeconds: number;
  /** Lower-cased host names exempt from the private-address block (WEBHOOK_ALLOWED_HOSTS). */
  webhookAllowedHosts: string[];
  db: {
    host: string;
    port: number;
    user: string;
    database: string;
    password: string;
    poolMax: number;
  };
  /** Derive a purpose-specific key from the application key. */
  deriveKey(purpose: string): Buffer;
}

function readNumber(name: string, fallback: number, check: (n: number) => boolean): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || !check(value)) {
    throw new Error(`Environment variable ${name} has an invalid value`);
  }
  return value;
}

/** Reads a secret from the file named by `<name>_FILE`, or from `<name>` itself. */
export function readSecret(name: string): string {
  const file = process.env[`${name}_FILE`];
  if (file) {
    const value = readFileSync(file, 'utf8').trim();
    if (value === '') throw new Error(`The file named by ${name}_FILE is empty`);
    return value;
  }
  const direct = process.env[name];
  if (direct) return direct;
  throw new Error(`Set ${name}_FILE or ${name}`);
}

function load(): Config {
  const appKey = Buffer.from(readSecret('APP_KEY'), 'utf8');
  if (appKey.length < 32) throw new Error('The application key is too short');
  return {
    port: readNumber('PORT', 8080, (n) => Number.isInteger(n) && n > 0 && n < 65536),
    host: process.env.HOST || '0.0.0.0',
    orderHoldSeconds: readNumber('ORDER_HOLD_SECONDS', 600, (n) => Number.isInteger(n) && n >= 1),
    webhookRetryBaseSeconds: readNumber('WEBHOOK_RETRY_BASE_SECONDS', 2, (n) => n >= 0),
    webhookAllowedHosts: (process.env.WEBHOOK_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host !== ''),
    db: {
      host: process.env.DB_HOST || '127.0.0.1',
      port: readNumber('DB_PORT', 5432, (n) => Number.isInteger(n) && n > 0 && n < 65536),
      user: process.env.DB_USER || 'gatehouse_app',
      database: process.env.DB_NAME || 'gatehouse',
      password: readSecret('DB_PASSWORD'),
      poolMax: readNumber('DB_POOL_MAX', 30, (n) => Number.isInteger(n) && n >= 2 && n <= 90),
    },
    deriveKey: (purpose: string) => createHmac('sha256', appKey).update(`gatehouse:${purpose}`).digest(),
  };
}

let cached: Config | undefined;

/** The process configuration, read once on first use. */
export function getConfig(): Config {
  cached ??= load();
  return cached;
}
