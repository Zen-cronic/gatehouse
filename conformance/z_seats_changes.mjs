// Reserved seats, what the second seats landing changed: a cancelled event answers
// 404 before any seat error, and a taken seat answers seat_unavailable before a
// sold-out line beside it answers sold_out.
import { api, reg, mkOrg, mkEvent, mkTT, publish, order, key, check, expect, summary } from './lib.mjs';
const owner = await reg('Odile Owner'); const org = await mkOrg(owner.token); const E = `/api/orgs/${org.id}/events`;
const ev = await mkEvent(owner.token, org.id); const T = (body) => api('POST', `${E}/${ev.id}/ticket-types`, { token: owner.token, body: { price_cents: 1000, ...body } });
const st = (await T({ name: 'Stalls', seats: ['A1', 'A2', 'A3'] })).body.ticket_type; const one = (await T({ name: 'Standing', quantity: 1 })).body.ticket_type; await publish(owner.token, org.id, ev.id);
const a = await reg('Ada Buyer'); const b = await reg('Ben Buyer'); const O = (u, items, k = key()) => order(u.token, ev.id, items, k);
const k1 = key(); const o1 = await O(a, [{ ticket_type_id: st.id, seats: ['A1'] }, { ticket_type_id: one.id, quantity: 1 }], k1); expect('take seat A1 and the only standing ticket', o1, 201);
expect('a taken seat beside a sold-out line -> 409 seat_unavailable', await O(b, [{ ticket_type_id: one.id, quantity: 1 }, { ticket_type_id: st.id, seats: ['A1'] }]), 409, 'seat_unavailable');
expect('the same with the lines the other way round', await O(b, [{ ticket_type_id: st.id, seats: ['A1'] }, { ticket_type_id: one.id, quantity: 1 }]), 409, 'seat_unavailable');
expect('a free seat beside a sold-out line -> 409 sold_out', await O(b, [{ ticket_type_id: st.id, seats: ['A2'] }, { ticket_type_id: one.id, quantity: 1 }]), 409, 'sold_out');
const map = (await api('GET', `/api/events/${ev.id}/ticket-types/${st.id}/seats`)).body.items; check('nothing was held by the refused orders (A2, A3 available)', map.filter((x) => x.status === 'available').map((x) => x.label).join() === 'A2,A3', JSON.stringify(map));
expect('an unknown label beside a taken seat -> 400 first', await O(b, [{ ticket_type_id: st.id, seats: ['A1', 'Z9'] }]), 400, 'validation_error');
// cancelled event
expect('cancel the event', await api('POST', `${E}/${ev.id}/cancel`, { token: owner.token }), 200);
expect('cancelled event, a taken seat -> 404', await O(b, [{ ticket_type_id: st.id, seats: ['A1'] }]), 404, 'not_found');
expect('cancelled event, an unknown label -> 404', await O(b, [{ ticket_type_id: st.id, seats: ['Z9'] }]), 404, 'not_found');
expect('cancelled event, quantity for a seated type -> 404', await O(b, [{ ticket_type_id: st.id, quantity: 1 }]), 404, 'not_found');
expect('cancelled event, a used key with a changed body -> 404', await O(a, [{ ticket_type_id: st.id, seats: ['A2'] }], k1), 404, 'not_found');
const rp = await O(a, [{ ticket_type_id: one.id, quantity: 1 }, { ticket_type_id: st.id, seats: ['a1'] }], k1); check('cancelled event, an exact replay still answers the stored 201', rp.status === 201 && JSON.stringify(rp.body) === JSON.stringify(o1.body), `${rp.status} ${rp.code}`);
expect('seat map of a cancelled event -> 404', await api('GET', `/api/events/${ev.id}/ticket-types/${st.id}/seats`), 404, 'not_found');
summary();
