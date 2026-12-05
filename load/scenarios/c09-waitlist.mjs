// C9: waitlist. One unit is released (its pending order cancelled) with 5
// people waiting, while 5 other buyers order it at once.
// Pass: the first in line gets the pending order for 1 ticket; nobody else
// gets the unit; the others move up one place; no oversell.
import { api, code, listAll, memberRemaining, order, registerUsers, requireRoutes, runRounds, setupEvent, show, tally, together } from '../lib.mjs';

const ID = 'C9';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`], ['POST', `/api/orders/${ZERO}/cancel`], ['POST', `/api/events/${ZERO}/ticket-types/${ZERO}/waitlist`]]);

const [owner, holder] = await registerUsers(2);
const waiters = await registerUsers(5);
const buyers = await registerUsers(5);

await runRounds(ID, async () => {
  const repro = [];
  const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 1, price_cents: 8000 }]);
  const wl = `/api/events/${event.id}/ticket-types/${tt.id}/waitlist`;
  const held = await order(holder.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  if (held.status !== 201) return { ok: false, repro: [show(held)] };
  for (const w of waiters) {
    const j = await api('POST', wl, { token: w.token });
    if (j.status !== 201) return { ok: false, repro: [`join: ${show(j)}`] };
  }
  const items = [{ ticket_type_id: tt.id, quantity: 1 }];
  const res = await together([
    () => api('POST', `/api/orders/${held.body.order.id}/cancel`, { token: holder.token }),
    ...buyers.map((b) => () => order(b.token, event.id, items)),
  ]);
  const [cancel, ...buys] = res;
  if (cancel.status !== 200) repro.push(`cancel of the holding order: ${show(cancel)}`);
  const bought = buys.filter((r) => r.status === 201).length;
  if (bought) repro.push(`${bought} outside buyers got the released unit while 5 people waited: ${JSON.stringify(tally(buys))}`);
  if (buys.some((r) => r.status >= 500)) repro.push(`5xx among buyers: ${JSON.stringify(tally(buys))}`);
  const firstOrders = (await listAll(waiters[0].token, '/api/me/orders')).filter((o) => o.event_id === event.id);
  const promoted = firstOrders.filter((o) => o.status === 'pending' && o.items?.[0]?.quantity === 1);
  if (promoted.length !== 1) repro.push(`first in line has orders ${JSON.stringify(firstOrders)} (expected one pending order for 1 ticket)`);
  for (let i = 1; i < 5; i++) {
    const ow = (await listAll(waiters[i].token, '/api/me/orders')).filter((o) => o.event_id === event.id);
    if (ow.length) repro.push(`waiter ${i + 1} also got an order: ${JSON.stringify(ow)}`);
    const pos = await api('GET', `${wl}/me`, { token: waiters[i].token });
    if (pos.body?.position !== i) repro.push(`waiter ${i + 1} position: ${show(pos)} (expected ${i})`);
  }
  const first = await api('GET', `${wl}/me`, { token: waiters[0].token });
  if (first.status !== 404) repro.push(`first in line still on the list: ${show(first)}`);
  const left = await memberRemaining(owner.token, org.id, event.id, tt.id);
  if (left !== 0) repro.push(`remaining is ${left}, expected 0`);
  return { ok: !repro.length, numbers: { outside_buyers_201: bought, promoted: promoted.length }, repro };
});
