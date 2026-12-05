// The sales window of a ticket type: sales_start and sales_end (D20), and
// what the window does to ordering.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import {
  registerUser, createOrg, createEvent, createTicketType, publishEvent, createOrder, localTime,
} from '../helpers/fixtures.mjs';
import { ticketTypeBody, ticketTypesPath, ticketTypePath, UTC_SECONDS } from '../helpers/events.mjs';

let owner;
let org;
let buyer;
let event;

before(async () => {
  [owner, buyer] = await Promise.all([
    registerUser({ name: 'Anneliese Mbeki' }),
    registerUser({ name: 'Gideon Arsenault' }),
  ]);
  org = await createOrg(owner.token, { name: 'Lakeshore Lantern Guild' });
  event = await createEvent(owner.token, org.id, { title: 'Midwinter Lantern Parade' });
});

const create = (overrides, eventId = event.id) =>
  api('POST', ticketTypesPath(org.id, eventId), { token: owner.token, body: ticketTypeBody(overrides) });

const patch = (ttId, body, eventId = event.id) =>
  api('PATCH', ticketTypePath(org.id, eventId, ttId), { token: owner.token, body });

const fromNow = (ms) => new Date(Date.now() + ms).toISOString();
const HOUR = 3600 * 1000;

test('D3: sales_start and sales_end with a Z are returned in UTC with whole seconds', async () => {
  const res = await create({ sales_start: '2027-01-10T09:00:00Z', sales_end: '2027-01-20T17:30:00Z' });
  assert.equal(res.status, 201);
  assert.equal(res.body.ticket_type.sales_start, '2027-01-10T09:00:00Z');
  assert.equal(res.body.ticket_type.sales_end, '2027-01-20T17:30:00Z');
});

test('D20: a sales time with an offset is accepted and returned in UTC', async () => {
  const res = await create({ sales_start: '2027-01-10T09:00:00+02:00', sales_end: '2027-01-20T17:30:00-05:00' });
  assert.equal(res.status, 201);
  assert.equal(res.body.ticket_type.sales_start, '2027-01-10T07:00:00Z');
  assert.equal(res.body.ticket_type.sales_end, '2027-01-20T22:30:00Z');
});

test('D3: a sales time with fractions of a second is accepted and returned without them', async () => {
  const res = await create({ sales_start: '2027-01-10T09:00:00.250Z' });
  assert.equal(res.status, 201);
  assert.match(res.body.ticket_type.sales_start, UTC_SECONDS);
});

test('sales_start alone or sales_end alone is accepted', async () => {
  const onlyStart = await create({ sales_start: '2027-01-10T09:00:00Z' });
  assert.equal(onlyStart.status, 201);
  assert.equal(onlyStart.body.ticket_type.sales_end, null);
  const onlyEnd = await create({ sales_end: '2027-01-20T17:30:00Z' });
  assert.equal(onlyEnd.status, 201);
  assert.equal(onlyEnd.body.ticket_type.sales_start, null);
});

const badWindows = [
  ['D20: sales_start has no Z or offset', { sales_start: '2027-01-10T09:00:00' }],
  ['D20: sales_end has no Z or offset', { sales_end: '2027-01-20T17:30' }],
  ['sales_start is not a time', { sales_start: 'opening night' }],
  ['sales_start is a number', { sales_start: 1800000000 }],
  ['sales_end is on an impossible date', { sales_end: '2027-02-30T10:00:00Z' }],
  ['D20: sales_end equals sales_start', { sales_start: '2027-01-10T09:00:00Z', sales_end: '2027-01-10T09:00:00Z' }],
  ['D20: sales_end is before sales_start', { sales_start: '2027-01-10T09:00:00Z', sales_end: '2027-01-09T09:00:00Z' }],
  ['D20: sales_end is before sales_start once offsets are applied', { sales_start: '2027-01-10T09:00:00-05:00', sales_end: '2027-01-10T10:00:00Z' }],
];

for (const [label, overrides] of badWindows) {
  test(`create returns 400 validation_error when ${label}`, async () => {
    expectError(await create(overrides), 400, 'validation_error');
  });
}

test('PATCH sets a sales window on a ticket type that had none', async () => {
  const tt = await createTicketType(owner.token, org.id, event.id);
  const res = await patch(tt.id, { sales_start: '2027-01-02T00:00:00Z', sales_end: '2027-01-03T00:00:00Z' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ticket_type, { ...tt, sales_start: '2027-01-02T00:00:00Z', sales_end: '2027-01-03T00:00:00Z' });
});

test('D20: PATCH with null clears sales_start and leaves sales_end', async () => {
  const made = await create({ sales_start: '2027-01-10T09:00:00Z', sales_end: '2027-01-20T17:30:00Z' });
  const res = await patch(made.body.ticket_type.id, { sales_start: null });
  assert.equal(res.status, 200);
  assert.equal(res.body.ticket_type.sales_start, null);
  assert.equal(res.body.ticket_type.sales_end, '2027-01-20T17:30:00Z');
});

test('D20: PATCH with null clears sales_end and leaves sales_start', async () => {
  const made = await create({ sales_start: '2027-01-10T09:00:00Z', sales_end: '2027-01-20T17:30:00Z' });
  const res = await patch(made.body.ticket_type.id, { sales_end: null });
  assert.equal(res.status, 200);
  assert.equal(res.body.ticket_type.sales_end, null);
  assert.equal(res.body.ticket_type.sales_start, '2027-01-10T09:00:00Z');
});

test('D22: PATCH checks a new sales_end against the stored sales_start', async () => {
  const made = await create({ sales_start: '2027-01-10T09:00:00Z' });
  expectError(await patch(made.body.ticket_type.id, { sales_end: '2027-01-09T09:00:00Z' }), 400, 'validation_error');
  const ok = await patch(made.body.ticket_type.id, { sales_end: '2027-01-11T09:00:00Z' });
  assert.equal(ok.status, 200);
});

test('D20: PATCH with a sales time that has no Z or offset returns 400 validation_error', async () => {
  const tt = await createTicketType(owner.token, org.id, event.id);
  expectError(await patch(tt.id, { sales_start: '2027-01-10T09:00' }), 400, 'validation_error');
});

// A published event, about 30 days ahead unless told otherwise, with one ticket type.
async function onSale(ttOverrides = {}, eventOverrides = {}) {
  const ev = await createEvent(owner.token, org.id, { title: 'Lantern Workshop', ...eventOverrides });
  const tt = await createTicketType(owner.token, org.id, ev.id, ttOverrides);
  await publishEvent(owner.token, org.id, ev.id);
  return { ev, tt };
}

const order = (ev, tt) => createOrder(buyer.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]);

test('an order inside the sales window is accepted', async () => {
  const { ev, tt } = await onSale({ sales_start: fromNow(-HOUR), sales_end: fromNow(HOUR) });
  const res = await order(ev, tt);
  assert.equal(res.status, 201);
});

test('an order before sales_start returns 409 sales_closed', async () => {
  const { ev, tt } = await onSale({ sales_start: fromNow(HOUR) });
  expectError(await order(ev, tt), 409, 'sales_closed');
});

test('an order after sales_end returns 409 sales_closed', async () => {
  const { ev, tt } = await onSale({ sales_start: fromNow(-2 * HOUR), sales_end: fromNow(-HOUR) });
  expectError(await order(ev, tt), 409, 'sales_closed');
});

test('without sales_end, sales are open until the event starts', async () => {
  const { ev, tt } = await onSale({ sales_start: fromNow(-HOUR) });
  const res = await order(ev, tt);
  assert.equal(res.status, 201);
});

test('sales close when the event starts, even with no sales_end', async () => {
  const { ev, tt } = await onSale({}, { starts_at_local: localTime(-1, 10), ends_at_local: localTime(40, 10) });
  expectError(await order(ev, tt), 409, 'sales_closed');
});

test('sales close when the event starts, even when sales_end is later', async () => {
  const { ev, tt } = await onSale(
    { sales_end: fromNow(24 * HOUR) },
    { starts_at_local: localTime(-1, 10), ends_at_local: localTime(40, 10) },
  );
  expectError(await order(ev, tt), 409, 'sales_closed');
});

test('D20: clearing sales_start with null opens sales', async () => {
  const { ev, tt } = await onSale({ sales_start: fromNow(HOUR) });
  expectError(await order(ev, tt), 409, 'sales_closed');
  const cleared = await patch(tt.id, { sales_start: null }, ev.id);
  assert.equal(cleared.status, 200);
  const res = await order(ev, tt);
  assert.equal(res.status, 201);
});

test('a closed window does not change remaining', async () => {
  const { ev, tt } = await onSale({ sales_start: fromNow(HOUR), quantity: 9 });
  expectError(await order(ev, tt), 409, 'sales_closed');
  const pub = await api('GET', `/api/events/${ev.id}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.ticket_types.find((t) => t.id === tt.id).remaining, 9);
});
