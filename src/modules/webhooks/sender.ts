import { createHmac } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { parseWebhookUrl, resolveTarget, UrlRejected } from './address-rules';
import type { CheckedAddress, WebhookTarget } from './address-rules';

// One delivery attempt: check the URL again, resolve the host once, check
// every address, then connect to the checked address. The original host name
// goes in the Host header and is the TLS server name (SNI and certificate
// check), so a second DNS answer cannot re-point the request after the check.
// Redirects are never followed. The whole attempt, DNS included, has a 5
// second limit, and at most a small part of the response body is read.

export const ATTEMPT_TIMEOUT_MS = 5000;
const MAX_RESPONSE_BYTES = 64 * 1024;

export type AttemptOutcome =
  | { kind: 'response'; statusCode: number }
  | { kind: 'blocked' }
  | { kind: 'unresolved' }
  | { kind: 'timeout' }
  | { kind: 'network' };

export function signatureHeader(secret: string, timestamp: string, body: Buffer): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')}`;
}

export function isSuccess(outcome: AttemptOutcome): boolean {
  return outcome.kind === 'response' && outcome.statusCode >= 200 && outcome.statusCode < 300;
}

export async function sendAttempt(rawUrl: string, secret: string, body: Buffer): Promise<AttemptOutcome> {
  const deadline = Date.now() + ATTEMPT_TIMEOUT_MS;

  let target: WebhookTarget;
  try {
    target = parseWebhookUrl(rawUrl);
  } catch (err) {
    if (err instanceof UrlRejected) return { kind: 'blocked' };
    throw err;
  }
  const resolution = await resolveTarget(target, Math.max(1, deadline - Date.now()));
  if (!resolution.ok) return { kind: resolution.reason === 'blocked' ? 'blocked' : 'unresolved' };
  if (deadline - Date.now() <= 0) return { kind: 'timeout' };

  // Signed at send time (D41): the timestamp header and the signed bytes are
  // exactly what goes on the wire.
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    Host: target.url.host,
    'Content-Type': 'application/json',
    'Content-Length': String(body.length),
    'User-Agent': 'Gatehouse-Webhooks/1.0',
    'X-Gatehouse-Timestamp': timestamp,
    'X-Gatehouse-Signature': signatureHeader(secret, timestamp, body),
  };
  const https = target.url.protocol === 'https:';
  // Try the checked addresses in order. Move to the next one only when the
  // connection could not be made, so a request that may have reached the
  // receiver is never sent twice in one attempt.
  for (const candidate of resolution.addresses) {
    const left = deadline - Date.now();
    if (left <= 0) return { kind: 'timeout' };
    const result = await post(candidate, left);
    if (result.connectFailed && candidate !== resolution.addresses[resolution.addresses.length - 1]) continue;
    return result.outcome;
  }
  return { kind: 'network' };

  function post(candidate: CheckedAddress, timeoutMs: number): Promise<{ outcome: AttemptOutcome; connectFailed: boolean }> {
    const options: RequestOptions & { servername?: string } = {
      method: 'POST',
      host: candidate.address,
      family: candidate.family,
      port: target.port,
      path: `${target.url.pathname}${target.url.search}`,
      headers,
      setHost: false,
      // A fresh connection per attempt: a pooled socket could belong to another address.
      agent: false,
    };
    // TLS: verify the certificate against the host name the user registered.
    if (https && !target.literal) options.servername = target.hostname.replace(/\.+$/, '');

    return new Promise((resolve) => {
      let settled = false;
      let connected = false;
      let req: ClientRequest | undefined;
      const finish = (outcome: AttemptOutcome): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ outcome, connectFailed: !connected && outcome.kind === 'network' });
      };
      const timer = setTimeout(() => {
        finish({ kind: 'timeout' });
        req?.destroy();
      }, timeoutMs);

      const onResponse = (res: IncomingMessage): void => {
        finish({ kind: 'response', statusCode: res.statusCode ?? 0 });
        // Read a little of the body so the receiver can finish writing, then close.
        let read = 0;
        const stop = setTimeout(() => res.destroy(), Math.max(0, deadline - Date.now()));
        res.on('data', (chunk: Buffer) => {
          read += chunk.length;
          if (read > MAX_RESPONSE_BYTES) res.destroy();
        });
        res.on('close', () => clearTimeout(stop));
        res.on('error', () => undefined);
      };

      try {
        req = (https ? httpsRequest : httpRequest)(options, onResponse);
      } catch {
        finish({ kind: 'network' });
        return;
      }
      req.on('socket', (socket) => {
        if (!socket.connecting) connected = true;
        else socket.once('connect', () => (connected = true));
      });
      // A 101 is a status the receiver sent: record it (a failure) and close.
      req.on('upgrade', (res: IncomingMessage, socket) => {
        finish({ kind: 'response', statusCode: res.statusCode ?? 101 });
        socket.destroy();
      });
      req.on('error', () => finish({ kind: 'network' }));
      req.end(body);
    });
  }
}
