// Seats scenario 6: the public seat map and the public event detail say
// nothing about who holds a seat.
//
//   Pass: no order id, user id, email, name, ticket id or ticket code appears in
//   those responses (no auth, a stranger, the buyer, the org owner), for held
//   and sold seats; seat items carry only label and status.
//
//   BASE_URL=http://localhost:8191 node security/seats-6-holder-privacy.mjs

import { api, fx, check, summary, show, seatedEvent, seatsPath, order } from './seats-common.mjs';

const s = await seatedEvent(['H1', 'H2', 'S1', 'S2', 'F1']);
const holder = await fx.registerUser();
const seller = await fx.registerUser();
const held = await order(holder.token, s.ev.id, [{ ticket_type_id: s.tt.id, seats: ['H1', 'H2'] }]);
const bought = await order(seller.token, s.ev.id, [{ ticket_type_id: s.tt.id, seats: ['S1', 'S2'] }]);
const paid = await fx.payOrder(seller.token, bought.body.order.id);
if (held.status !== 201 || paid.status !== 200) throw new Error(`setup failed: ${show(held)} ${show(paid)}`);

const secrets = [
  ['held order id', held.body.order.id],
  ['paid order id', bought.body.order.id],
  ['holder user id', holder.user.id],
  ['buyer user id', seller.user.id],
  ['holder email', holder.email],
  ['buyer email', seller.email],
  ['holder name', holder.name],
  ['buyer name', seller.name],
  ...paid.body.tickets.flatMap((t) => [['ticket id', t.id], ['ticket code', t.code]]),
];
const badKeys = /"(order_id|user_id|buyer|holder|holder_email|email|ticket_id|ticket|code|held_by|sold_to|expires_at|name)"\s*:/;

const viewers = [['no auth', undefined], ['stranger', (await fx.registerUser()).token], ['holder', holder.token], ['buyer', seller.token], ['org owner', s.owner.token]];
for (const [who, token] of viewers) {
  for (const [what, path] of [['seat map', seatsPath(s.ev.id, s.tt.id)], ['seat map limit=1 pages', seatsPath(s.ev.id, s.tt.id, '?limit=1')], ['event detail', `/api/events/${s.ev.id}`], ['public events list', `/api/events?limit=100&org=${encodeURIComponent(s.org.slug)}`]]) {
    const res = await api('GET', path, { token });
    const found = secrets.filter(([, v]) => v && res.text.includes(v)).map(([k]) => k);
    check(`${what} (${who}): no holder data`, res.status === 200 && found.length === 0, `${show(res)} contains ${found.join(', ')}`);
    if (what === 'seat map') {
      const keysOk = res.body.items.every((i) => Object.keys(i).sort().join(',') === 'label,status');
      check(`${what} (${who}): items carry only label and status`, keysOk && !badKeys.test(res.text), show(res));
      const statuses = res.body.items.map((i) => `${i.label}:${i.status}`).join(',');
      check(`${what} (${who}): statuses are held/sold/available as expected`, statuses === 'H1:held,H2:held,S1:sold,S2:sold,F1:available', statuses);
    }
  }
}
// Headers of the seat map must not carry holder data either.
{
  const res = await api('GET', seatsPath(s.ev.id, s.tt.id));
  const h = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');
  const found = secrets.filter(([, v]) => v && h.includes(v)).map(([k]) => k);
  check('seat map headers: no holder data', found.length === 0, found.join(', '));
}
// A second buyer told "seat_unavailable" learns nothing about who holds it.
{
  const other = await fx.registerUser();
  for (const seat of ['H1', 'S1']) {
    const res = await order(other.token, s.ev.id, [{ ticket_type_id: s.tt.id, seats: [seat] }]);
    const found = secrets.filter(([, v]) => v && res.text.includes(v)).map(([k]) => k);
    check(`order for taken ${seat} -> 409 seat_unavailable with no holder data`, res.status === 409 && res.body?.error?.code === 'seat_unavailable' && found.length === 0, `${show(res)} ${found.join(', ')}`);
  }
}
summary('seats-6-holder-privacy');
