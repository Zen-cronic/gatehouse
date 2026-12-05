import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { getConfig } from '../../config';

// Webhook secrets at rest. The secret is needed in clear text to sign each
// delivery, so it cannot be hashed. It is stored encrypted with AES-256-GCM
// under a key derived from the application key, with the webhook id as
// associated data: a database dump alone does not yield a usable secret, and
// a ciphertext copied onto another webhook row does not decrypt.

const PREFIX = 'v1:';
let key: Buffer | undefined;

function secretKey(): Buffer {
  key ??= getConfig().deriveKey('webhook-secret-encryption');
  return key;
}

export function sealSecret(webhookId: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretKey(), iv);
  cipher.setAAD(Buffer.from(webhookId, 'utf8'));
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

/** Throws when the stored value was not sealed for this webhook with this key. */
export function openSecret(webhookId: string, stored: string): string {
  if (!stored.startsWith(PREFIX)) throw new Error('Unknown webhook secret format');
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', secretKey(), raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(webhookId, 'utf8'));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}
