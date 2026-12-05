// Addendum B part 4: when a transfer is refused for the state of the ticket or
// its event (409), the limit of three transfers, and the order of the checks.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType, localTime, registerUser } from '../helpers/fixtures.mjs';
import { HEADER, cancelEvent, importCsv, toCsv } from '../helpers/door.mjs';
import {
  attendees, brief, checkIn, freshEmail, getTicket, mustTransfer, postTransfer, readTicket, refund, refused, sameCode, transfer,
  transferWorld,
} from '../helpers/transfers.mjs';

// The ticket is still held by `holder`, with the count and the code it had.
async function unchanged(holder, ticketId, { count = 0, code, status = 'valid' } = {}) {
  const now = await readTicket(holder.token, ticketId);
  assert.ok(now.holder_email === holder.email, 'the holder did not change');
  assert.ok(now.transfer_count === count, `transfer_count is still ${count}`);
  assert.ok(now.status === status, `the ticket is still ${status}`);
  if (code) sameCode(now.code, code, 'the code did not change');
  return now;
}

const patchEvent = (w, body) => api('PATCH', `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body });

describe('transfer: ticket state', () => {
  let w;
  let voided;
  let admitted;

  before(async () => {
    w = await transferWorld({ tickets: 4 });
    [voided, admitted] = w.tickets;
    const refunded = await refund(w.owner.token, w.org.id, w.order.id, [voided.id]);
    assert.ok(refunded.status === 201, `refund: ${brief(refunded)}`);
    const door = await checkIn(w.staff.token, w.org.id, w.event.id, admitted.code);
    assert.ok(door.status === 200, `check-in: ${brief(door)}`);
  });

  test('T5: a void ticket: 409 ticket_void, and its holder still reads it as void', async () => {
    refused(await transfer(w.buyer.token, voided.id, freshEmail()), 409, 'ticket_void');
    await unchanged(w.buyer, voided.id, { status: 'void' });
  });

  test('T6: a checked-in ticket: 409 ticket_checked_in, and its holder still reads it as checked in', async () => {
    refused(await transfer(w.buyer.token, admitted.id, freshEmail()), 409, 'ticket_checked_in');
    const now = await unchanged(w.buyer, admitted.id, { status: 'checked_in', code: admitted.code });
    assert.ok(typeof now.checked_in_at === 'string', 'checked_in_at is set');
  });

  test('D1: a bad to_email on a void or checked-in ticket is 400, before the 409', async () => {
    for (const t of [voided, admitted]) {
      refused(await transfer(w.buyer.token, t.id, 'not-an-email'), 400, 'validation_error');
      refused(await postTransfer(w.buyer.token, t.id, {}), 400, 'validation_error');
      refused(await transfer(w.buyer.token, t.id, w.buyer.email.toUpperCase()), 400, 'validation_error');
      refused(await postTransfer(w.buyer.token, t.id, { to_email: freshEmail(), note: 'x' }), 400, 'validation_error');
    }
  });

  test('D1: someone who is not the holder of a void or checked-in ticket gets 404, before the 409', async () => {
    for (const t of [voided, admitted]) {
      for (const who of [w.owner, w.staff, w.stranger]) {
        expectError(await transfer(who.token, t.id, freshEmail()), 404, 'not_found');
        expectError(await getTicket(who.token, t.id), 404, 'not_found');
      }
    }
  });

  test('D1: no token on a void or checked-in ticket is 401, before everything', async () => {
    for (const t of [voided, admitted]) {
      expectError(await postTransfer(undefined, t.id, { to_email: freshEmail() }), 401, 'unauthenticated');
    }
  });

  test('a valid ticket of the same order still transfers', async () => {
    const moved = await mustTransfer(w.buyer.token, w.tickets[2].id, freshEmail());
    assert.ok(moved.transfer_count === 1, 'transfer_count is 1');
  });
});

describe('transfer: event state', () => {
  test('T7: an event that has started: 409 transfer_closed; moved back into the future, the transfer goes through', async () => {
    const w = await transferWorld({ tickets: 1 });
    const [t] = w.tickets;
    const past = await patchEvent(w, { starts_at_local: localTime(-1, 9) });
    assert.ok(past.status === 200, `moving the start into the past: ${brief(past)}`);
    refused(await transfer(w.buyer.token, t.id, freshEmail()), 409, 'transfer_closed');
    await unchanged(w.buyer, t.id, { code: t.code });
    refused(await transfer(w.buyer.token, t.id, 'not-an-email'), 400, 'validation_error');
    expectError(await transfer(w.stranger.token, t.id, freshEmail()), 404, 'not_found');

    const future = await patchEvent(w, { starts_at_local: localTime(20, 19) });
    assert.ok(future.status === 200, `moving the start back: ${brief(future)}`);
    const moved = await mustTransfer(w.buyer.token, t.id, freshEmail());
    assert.ok(moved.transfer_count === 1, 'transfer_count is 1');
  });

  test('T7: an event that is over: 409 transfer_closed', async () => {
    const w = await transferWorld({ tickets: 1 });
    const [t] = w.tickets;
    const past = await patchEvent(w, { starts_at_local: localTime(-3, 19), ends_at_local: localTime(-3, 22) });
    assert.ok(past.status === 200, `moving the event into the past: ${brief(past)}`);
    refused(await transfer(w.buyer.token, t.id, freshEmail()), 409, 'transfer_closed');
    await unchanged(w.buyer, t.id, { code: t.code });
  });

  test('T7 D36: a ticket imported into a draft event: 409 transfer_closed; once published, the transfer goes through', async () => {
    const w = await transferWorld({ tickets: 1 });
    const draft = await createEvent(w.owner.token, w.org.id, { title: 'Founders Supper' });
    await createTicketType(w.owner.token, w.org.id, draft.id, { name: 'Supper Seat', quantity: 5 });
    const guest = await registerUser({ name: 'Anneliese Okoro' });
    const imported = await importCsv(w.owner.token, w.org.id, draft.id, toCsv([HEADER, [guest.email, guest.name, 'Supper Seat']]));
    assert.ok(imported.status === 200 && imported.body.imported === 1, `import: ${brief(imported)}`);
    const listed = (await attendees(w.owner.token, w.org.id, draft.id)).find((x) => x.holder_email === guest.email);
    assert.ok(listed, 'the imported ticket is in the attendee list');

    refused(await transfer(guest.token, listed.id, freshEmail()), 409, 'transfer_closed');
    await unchanged(guest, listed.id);
    refused(await transfer(guest.token, listed.id, 'not-an-email'), 400, 'validation_error');

    const published = await api('POST', `/api/orgs/${w.org.id}/events/${draft.id}/publish`, { token: w.owner.token });
    assert.ok(published.status === 200, `publish: ${brief(published)}`);
    const moved = await mustTransfer(guest.token, listed.id, freshEmail());
    assert.ok(moved.transfer_count === 1, 'transfer_count is 1');
  });

  test('T7 T5: a cancelled event: 409, as transfer_closed or as ticket_void (its tickets are void)', async () => {
    const w = await transferWorld({ tickets: 1 });
    const [t] = w.tickets;
    const cancelled = await cancelEvent(w.owner.token, w.org.id, w.event.id);
    assert.ok(cancelled.status === 200, `cancel: ${brief(cancelled)}`);
    const res = await transfer(w.buyer.token, t.id, freshEmail());
    assert.ok(res.status === 409, `expected 409, got ${brief(res)}`);
    assert.ok(['transfer_closed', 'ticket_void'].includes(res.body?.error?.code), `expected transfer_closed or ticket_void, got ${brief(res)}`);
    await unchanged(w.buyer, t.id, { status: 'void' });
    refused(await transfer(w.buyer.token, t.id, 'not-an-email'), 400, 'validation_error');
    expectError(await transfer(w.stranger.token, t.id, freshEmail()), 404, 'not_found');
  });
});

describe('transfer: the limit of three', () => {
  let w;
  let ticket;
  const holders = [];

  before(async () => {
    w = await transferWorld({ tickets: 2 });
    [ticket] = w.tickets;
    holders.push(w.buyer);
    for (let hop = 1; hop <= 3; hop += 1) {
      const next = await registerUser();
      const from = holders[holders.length - 1];
      // A refused attempt between two transfers is not counted.
      refused(await transfer(from.token, ticket.id, 'not-an-email'), 400, 'validation_error');
      const moved = await mustTransfer(from.token, ticket.id, next.email);
      assert.ok(moved.transfer_count === hop, `transfer ${hop} answers transfer_count ${hop}`);
      assert.ok(moved.holder_email === next.email, `transfer ${hop} sets the holder`);
      holders.push(next);
    }
  });

  test('T10: three transfers succeed and the fourth is 409 transfer_limit_reached', async () => {
    const last = holders[3];
    const held = await unchanged(last, ticket.id, { count: 3 });
    refused(await transfer(last.token, ticket.id, freshEmail()), 409, 'transfer_limit_reached');
    refused(await transfer(last.token, ticket.id, w.buyer.email), 409, 'transfer_limit_reached');
    await unchanged(last, ticket.id, { count: 3, code: held.code });
  });

  test('D1: at the limit, a bad to_email is 400 and an earlier holder gets 404', async () => {
    const last = holders[3];
    refused(await transfer(last.token, ticket.id, 'not-an-email'), 400, 'validation_error');
    refused(await transfer(last.token, ticket.id, last.email), 400, 'validation_error');
    for (const earlier of holders.slice(0, 3)) {
      expectError(await transfer(earlier.token, ticket.id, freshEmail()), 404, 'not_found');
      expectError(await getTicket(earlier.token, ticket.id), 404, 'not_found');
    }
    expectError(await transfer(w.owner.token, ticket.id, freshEmail()), 404, 'not_found');
  });

  test('T10: the limit is counted per ticket', async () => {
    const other = w.tickets[1];
    const moved = await mustTransfer(w.buyer.token, other.id, freshEmail());
    assert.ok(moved.transfer_count === 1, 'another ticket of the same order starts from 0');
  });

  test('T10: at the limit the ticket is still valid and its code still checks in', async () => {
    const last = holders[3];
    const held = await unchanged(last, ticket.id, { count: 3 });
    refused(await transfer(last.token, ticket.id, freshEmail()), 409, 'transfer_limit_reached');
    const door = await checkIn(w.owner.token, w.org.id, w.event.id, held.code);
    assert.ok(door.status === 200, `check-in after three transfers: ${brief(door)}`);
    assert.ok(door.body.ticket.id === ticket.id && door.body.ticket.holder_email === last.email, 'the last holder is let in');
  });
});
