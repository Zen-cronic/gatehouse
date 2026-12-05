// Shared helpers for the fees and tax load scenarios (FT-C1, FT-C2, FT-P1, FT-P2).
// Node 24, no dependencies. Reuses load/lib.mjs; the only target is the
// b-pricing stack on port 8189.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

if (!process.env.BASE_URL) process.env.BASE_URL = 'http://localhost:8189';
if (!/:8189\/?$/.test(process.env.BASE_URL)) {
  console.error(`refusing to run against ${process.env.BASE_URL}: these scripts only target port 8189`);
  process.exit(2);
}

export const lib = await import('../lib.mjs');
const { api, sleep, createEvent, createTicketType, publish, show } = lib;

export const LANDING = fileURLToPath(new URL('../../.env.landing', import.meta.url));

/** Waits while a landing is rebuilding the stack, then until health answers. */
export async function gate() {
  let said = false;
  while (existsSync(LANDING)) {
    if (!said) console.log('landing in progress (.env.landing present): waiting');
    said = true;
    await sleep(30000);
  }
  for (;;) {
    const res = await api('GET', '/api/health', { timeoutMs: 3000 });
    if (res.status === 200) return;
    console.log(`health answered ${res.status} ${res.text?.slice(0, 80)}: retrying in 20 s`);
    await sleep(20000);
  }
}

/** Tax per ticket, as decision B2 states it. */
export function taxOf(pricePaid, fee, rateBps) {
  return Math.floor(((pricePaid + fee) * rateBps + 5000) / 10000);
}

/** An event with a tax rate and ticket types with fees, published. */
export async function feeEvent(owner, orgId, taxRateBps, types) {
  const ev = await createEvent(owner.token, orgId);
  if (taxRateBps !== undefined) {
    const p = await api('PATCH', `/api/orgs/${orgId}/events/${ev.id}`, { token: owner.token, body: { tax_rate_bps: taxRateBps } });
    if (p.status !== 200) throw new Error(`set tax rate failed: ${show(p)}`);
  }
  const ticketTypes = [];
  for (const t of types) ticketTypes.push(await createTicketType(owner.token, orgId, ev.id, t));
  await publish(owner.token, orgId, ev.id);
  return { event: { ...ev, tax_rate_bps: taxRateBps ?? 0 }, ticketTypes };
}

/** Runs fn over items with n workers. */
export async function pool(items, n, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

export const PAIDISH = new Set(['paid', 'partially_refunded', 'refunded']);
