// Reserved seats: the seat map's list rules, and the seat in the door
// features (Addendum B, part 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { createTicketType, publishEvent, registerUser } from '../helpers/fixtures.mjs';
import { checkIn, exportCsv, importCsv, listAttendees, toCsv, HEADER, guestRow } from '../helpers/door.mjs';
import { allSeats, buySeats, createSeatedType, draftEvent, holdSeats, labels, seatedEvent, seatMap } from '../helpers/seats.mjs';

test('the seat map lists {label, status} in creation order, a page at a time', async () => {
  const created = ['Z9', 'a-1', 'M5', 'B2', 'b3', '007', 'ROW-K-12'];
  const w = await seatedEvent({ seats: created });
  const buyer = await registerUser();
  await holdSeats(buyer.token, w.event.id, w.seated.id, ['m5']);
  await buySeats(buyer.token, w.event.id, w.seated.id, ['B3']);

  const first = await seatMap(w.event.id, w.seated.id, '?limit=3');
  assert.equal(first.status, 200, brief(first));
  assert.deepEqual(first.body.items, [
    { label: 'Z9', status: 'available' },
    { label: 'a-1', status: 'available' },
    { label: 'M5', status: 'held' },
  ]);
  assert.equal(typeof first.body.next_cursor, 'string');
  const all = await allSeats(w.event.id, w.seated.id, 2);
  assert.deepEqual(all.map((s) => s.label), created, 'creation order, every seat once');
  assert.equal(all.find((s) => s.label === 'b3').status, 'sold');
  for (const seat of all) assert.deepEqual(Object.keys(seat).sort(), ['label', 'status'], 'nothing about the holder');

  expectError(await seatMap(w.event.id, w.seated.id, '?limit=0'), 400, 'validation_error');
  expectError(await seatMap(w.event.id, w.seated.id, '?cursor=not-a-cursor'), 400, 'validation_error');
  // A cursor belongs to its list: the same position in another ticket type's map is refused.
  const other = await seatedEvent({ seats: created });
  const foreign = await seatMap(other.event.id, other.seated.id, `?cursor=${encodeURIComponent(first.body.next_cursor)}`);
  expectError(foreign, 400, 'validation_error');
});

test('the seat map is public for published events only, and empty for an unseated type', async () => {
  const base = await draftEvent();
  const seated = await createSeatedType(base.owner.token, base.org.id, base.event.id, labels(2));
  const plain = await createTicketType(base.owner.token, base.org.id, base.event.id, { name: 'General Admission', quantity: 5 });
  expectError(await seatMap(base.event.id, seated.id), 404, 'not_found');
  expectError(await seatMap(base.event.id, seated.id, '', base.owner.token), 404, 'not_found');
  await publishEvent(base.owner.token, base.org.id, base.event.id);
  assert.equal((await seatMap(base.event.id, seated.id)).status, 200);
  const none = await seatMap(base.event.id, plain.id);
  assert.equal(none.status, 200, brief(none));
  assert.deepEqual(none.body, { items: [], next_cursor: null });
  // A ticket type of another event under this event's path is unknown.
  const other = await seatedEvent({ seats: labels(2) });
  expectError(await seatMap(base.event.id, other.seated.id), 404, 'not_found');
});

test('CSV import rows for a seated type are reported in errors; other rows are imported', async () => {
  const base = await draftEvent();
  await createSeatedType(base.owner.token, base.org.id, base.event.id, labels(3), { name: 'Orchestra' });
  await createTicketType(base.owner.token, base.org.id, base.event.id, { name: 'General Admission', quantity: 5 });
  await publishEvent(base.owner.token, base.org.id, base.event.id);
  const csv = toCsv([HEADER, guestRow('Marta Lindqvist', 'Orchestra'), guestRow('Tomas Okafor'), guestRow('Ines Carvalho', 'Orchestra')]);
  const res = await importCsv(base.owner.token, base.org.id, base.event.id, csv);
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.imported, 1);
  assert.deepEqual(res.body.errors.map((e) => e.row), [1, 3]);
});

test('check-in, the attendee list and the export show the seat; the export has a seat column after ticket_type', async () => {
  const w = await seatedEvent({ seats: ['Box-a', 'C9'], unseated: true });
  const buyer = await registerUser();
  const { tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['box-A']);
  const general = await api('POST', `/api/events/${w.event.id}/orders`, {
    token: buyer.token,
    body: { items: [{ ticket_type_id: w.general.id, quantity: 1 }] },
    headers: { 'Idempotency-Key': `k-${tickets[0].id}` },
  });
  assert.equal(general.status, 201, brief(general));
  assert.equal((await api('POST', `/api/orders/${general.body.order.id}/pay`, { token: buyer.token, body: { card_number: '4242424242424242' } })).status, 200);

  const admitted = await checkIn(w.owner.token, w.org.id, w.event.id, tickets[0].code);
  assert.equal(admitted.status, 200, brief(admitted));
  assert.equal(admitted.body.ticket.seat, 'Box-a');

  const list = await listAttendees(w.owner.token, w.org.id, w.event.id);
  assert.equal(list.status, 200, brief(list));
  assert.deepEqual(list.body.items.map((t) => t.seat), ['Box-a', null]);

  const out = await exportCsv(w.owner.token, w.org.id, w.event.id);
  assert.equal(out.res.status, 200, brief(out.res));
  assert.deepEqual(out.header, ['ticket_id', 'email', 'name', 'ticket_type', 'seat', 'status', 'checked_in_at']);
  assert.deepEqual(out.records.map((r) => r.seat), ['Box-a', '']);
});
