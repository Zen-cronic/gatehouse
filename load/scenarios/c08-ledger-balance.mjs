// C8: ledger balance. 60 s of mixed orders, payments, declines, refunds,
// cancels and one event cancellation from 30 clients.
// Pass: gross_cents equals the total of every order paid; refunded_cents equals
// the price of every ticket voided by refund or cancellation; net_cents is the
// difference; no ticket refunded twice (refund entries per order equal its void
// tickets); every order that answered 200 to pay is still paid; no 5xx.
import { requireRoutes, runRounds } from '../lib.mjs';
import { runMixed } from './mixed-money.mjs';

const ID = 'C8';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`], ['POST', `/api/orders/${ZERO}/pay`], ['POST', `/api/orders/${ZERO}/cancel`], ['POST', `/api/orgs/${ZERO}/orders/${ZERO}/refunds`], ['GET', `/api/orgs/${ZERO}/ledger`], ['GET', `/api/orgs/${ZERO}/orders`]]);

await runRounds(ID, async () => {
  const { repro, numbers } = await runMixed({ seconds: Number(process.env.C8_SECONDS || 60), clients: 30 });
  return { ok: !repro.length, numbers, repro: repro.slice(0, 12) };
}, { rounds: Number(process.env.C8_ROUNDS || process.env.ROUNDS || 10) });
