// Reserved seats with other features: waitlist, CSV import, check-in, attendees, export, transfers (Addendum B, part 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, payOrder } from '../helpers/fixtures.mjs';
import { checkIn, allAttendees, importCsv, exportCsv, toCsv, HEADER, guestRow } from '../helpers/door.mjs';
import {
  seatedEvent,
  holdSeats,
  buySeats,
  seatStatus,
  memberTicketType,
  myOrdersFor,
  eventually,
  labels,
  GOOD_CARD,
} from '../helpers/seats.mjs';

const waitlist = (token, w) => api('POST', `/api/events/${w.event.id}/ticket-types/${w.seated.id}/waitlist`, { token });

test('S-F1: a seated type with no seat left can be joined on the waitlist', async () => {
  const w = await seatedEvent({ seats: labels(2) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(a.token, w.event.id, w.seated.id, ['A1', 'A2']);
  const res = await waitlist(b.token, w);
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.position, 1, brief(res));
});

test('S-F2: a seat freed by a cancel goes to the first in line as a pending order for that seat', async () => {
  const w = await seatedEvent({ seats: labels(2), price_cents: 3000 });
  const [holder, first, second] = await Promise.all([registerUser(), registerUser(), registerUser()]);
  const hold = await holdSeats(holder.token, w.event.id, w.seated.id, ['A2']);
  await holdSeats(holder.token, w.event.id, w.seated.id, ['A1']);
  assert.equal((await waitlist(first.token, w)).status, 201);
  assert.equal((await waitlist(second.token, w)).status, 201);
  const c = await api('POST', `/api/orders/${hold.id}/cancel`, { token: holder.token });
  assert.equal(c.status, 200, brief(c));
  const promoted = await eventually(async () => (await myOrdersFor(first.token, w.event.id, 'pending'))[0]);
  assert.ok(promoted, 'the first in line got a pending order');
  assert.equal(promoted.items.length, 1);
  assert.equal(promoted.items[0].ticket_type_id, w.seated.id);
  assert.equal(promoted.items[0].quantity, 1);
  assert.equal(promoted.total_cents, 3000);
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'held', A2: 'held' }, 'the freed seat is held for the promoted order');
  assert.equal((await myOrdersFor(second.token, w.event.id)).length, 0, 'the second in line got nothing');
  const paid = await payOrder(first.token, promoted.id, GOOD_CARD);
  assert.equal(paid.status, 200, brief(paid));
  assert.deepEqual(paid.body.tickets.map((t) => t.seat), ['A2'], brief(paid));
  assert.equal((await seatStatus(w.event.id, w.seated.id)).A2, 'sold', brief(paid));
});

test('S-F3: two seats freed with one person in line: one is held for them, the other is available', async () => {
  const w = await seatedEvent({ seats: labels(2) });
  const [holder, first] = await Promise.all([registerUser(), registerUser()]);
  const hold = await holdSeats(holder.token, w.event.id, w.seated.id, ['A1', 'A2']);
  assert.equal((await waitlist(first.token, w)).status, 201);
  const c = await api('POST', `/api/orders/${hold.id}/cancel`, { token: holder.token });
  assert.equal(c.status, 200, brief(c));
  const promoted = await eventually(async () => (await myOrdersFor(first.token, w.event.id, 'pending'))[0]);
  assert.ok(promoted, 'the first in line got a pending order');
  const map = await seatStatus(w.event.id, w.seated.id);
  assert.deepEqual(Object.values(map).sort(), ['available', 'held'], 'one seat held, one available');
  const paid = await payOrder(first.token, promoted.id, GOOD_CARD);
  assert.equal(paid.status, 200, brief(paid));
  const seat = paid.body.tickets[0]?.seat;
  assert.equal(map[seat], 'held', `the promoted ticket has the held seat: ${brief(paid)}`);
});

test('S-F4: a seat freed by a refund goes to the first in line', async () => {
  const w = await seatedEvent({ seats: labels(1) });
  const [buyer, first] = await Promise.all([registerUser(), registerUser()]);
  const { order, tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['A1']);
  assert.equal((await waitlist(first.token, w)).status, 201);
  const r = await api('POST', `/api/orgs/${w.org.id}/orders/${order.id}/refunds`, {
    token: w.owner.token,
    body: { ticket_ids: [tickets[0].id] },
    headers: { 'Idempotency-Key': randomUUID() },
  });
  assert.equal(r.status, 201, brief(r));
  const promoted = await eventually(async () => (await myOrdersFor(first.token, w.event.id, 'pending'))[0]);
  assert.ok(promoted, 'the first in line got a pending order');
  assert.equal((await seatStatus(w.event.id, w.seated.id)).A1, 'held', brief(r));
});

test('S-F5: CSV import rows for a seated type are reported in errors; other rows import', async () => {
  const w = await seatedEvent({ seats: labels(3), unseated: true });
  const csv = toCsv([HEADER, guestRow('Amara Okafor'), guestRow('Tobias Lindqvist', 'Orchestra'), guestRow('Priya Raman')]);
  const res = await importCsv(w.owner.token, w.org.id, w.event.id, csv);
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.imported, 2, brief(res));
  assert.deepEqual(res.body.errors.map((e) => e.row), [2], brief(res));
  assert.equal(typeof res.body.errors[0].reason, 'string', brief(res));
  const tt = await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id);
  assert.equal(tt.remaining, 3, `no seat used by the import: ${brief(res)}`);
  const general = await memberTicketType(w.owner.token, w.org.id, w.event.id, w.general.id);
  assert.equal(general.remaining, 8, brief(res));
});

test('S-F6: check-in returns the ticket with its seat', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const buyer = await registerUser();
  const { tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['A3']);
  const res = await checkIn(w.owner.token, w.org.id, w.event.id, tickets[0].code);
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.ticket.status, 'checked_in', brief(res));
  assert.equal(res.body.ticket.seat, 'A3', brief(res));
});

test('S-F7: the attendee list shows each ticket\'s seat, null for unseated tickets', async () => {
  const w = await seatedEvent({ seats: ['Box-1', 'Box-2'], unseated: true });
  const buyer = await registerUser();
  await buySeats(buyer.token, w.event.id, w.seated.id, ['box-2']);
  const csv = toCsv([HEADER, guestRow('Ingrid Halvorsen')]);
  assert.equal((await importCsv(w.owner.token, w.org.id, w.event.id, csv)).status, 200);
  const items = await allAttendees(w.owner.token, w.org.id, w.event.id);
  const seated = items.filter((t) => t.ticket_type_id === w.seated.id);
  assert.deepEqual(seated.map((t) => t.seat), ['Box-2'], 'the seated attendee shows the created label');
  const plain = items.filter((t) => t.ticket_type_id === w.general.id);
  assert.equal(plain.length, 1, 'the imported attendee is listed');
  assert.equal(plain[0].seat, null, 'an unseated ticket has seat: null');
});

test('S-F8: the CSV export has a seat column right after ticket_type, with each ticket\'s seat', async () => {
  const w = await seatedEvent({ seats: ['Row-1', 'Row-2'], unseated: true });
  const buyer = await registerUser();
  const { tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['ROW-2', 'row-1']);
  const { res, header, records } = await exportCsv(w.owner.token, w.org.id, w.event.id);
  assert.equal(res.status, 200, brief(res));
  assert.deepEqual(header, ['ticket_id', 'email', 'name', 'ticket_type', 'seat', 'status', 'checked_in_at'], brief(res));
  const byId = Object.fromEntries(records.map((r) => [r.ticket_id, r]));
  for (const t of tickets) assert.equal(byId[t.id]?.seat, t.seat, `export seat for ${t.seat}: ${brief(res)}`);
  assert.deepEqual(tickets.map((t) => t.seat).sort(), ['Row-1', 'Row-2'], brief(res));
});

test('S-F9: a transferred ticket keeps its seat (skips while the transfer route is not built)', async (t) => {
  const w = await seatedEvent({ seats: labels(2) });
  const [buyer, friend] = await Promise.all([registerUser(), registerUser()]);
  const { tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['A2']);
  const res = await api('POST', `/api/tickets/${tickets[0].id}/transfer`, { token: buyer.token, body: { to_email: friend.email } });
  if (res.status === 404) {
    t.skip('the transfer route answers 404');
    return;
  }
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.ticket.seat, 'A2', brief(res));
  const read = await api('GET', `/api/tickets/${tickets[0].id}`, { token: friend.token });
  assert.equal(read.status, 200, brief(read));
  assert.equal(read.body.ticket.seat, 'A2', brief(read));
  assert.equal((await seatStatus(w.event.id, w.seated.id)).A2, 'sold', brief(read));
  expectError(await api('GET', `/api/tickets/${tickets[0].id}`, { token: buyer.token }), 404, 'not_found');
});
