// Addendum B part 4: GET /api/tickets/{ticketId} and POST /api/tickets/{ticketId}/transfer,
// and who may call them. Only the current holder may; anyone else gets 404.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, expectError } from '../helpers/api.mjs';
import { buyTickets, createEvent, createOrg, createTicketType, registerUser } from '../helpers/fixtures.mjs';
import { HEADER, importCsv, toCsv } from '../helpers/door.mjs';
import {
  TICKET_KEYS, attendees, brief, freshEmail, getTicket, leaks, mustTransfer, myTickets, readTicket, sameCode, ticketPath,
  transfer, transferPath, transferWorld,
} from '../helpers/transfers.mjs';

const BAD_TOKEN = 'not-a-session-token';

describe('ticket routes: who may call them', () => {
  let w;

  before(async () => {
    w = await transferWorld({ tickets: 8 });
  });

  // The ticket is still the buyer's, never passed on.
  async function untouched(ticket) {
    const now = await readTicket(w.buyer.token, ticket.id);
    assert.ok(now.holder_email === w.buyer.email, 'the buyer still holds the ticket');
    assert.ok(now.transfer_count === 0, 'the ticket was never transferred');
    sameCode(now.code, ticket.code, 'the code did not change');
  }

  test('T2: the holder reads their ticket: 200 {ticket} with its code and transfer_count 0', async () => {
    const t = w.tickets[0];
    const res = await getTicket(w.buyer.token, t.id);
    assert.ok(res.status === 200, brief(res));
    assert.deepEqual(Object.keys(res.body), ['ticket']);
    const ticket = res.body.ticket;
    for (const k of TICKET_KEYS) assert.ok(k in ticket, `ticket is missing "${k}"`);
    assert.equal(ticket.id, t.id);
    assert.equal(ticket.order_id, w.order.id);
    assert.equal(ticket.event_id, w.event.id);
    assert.equal(ticket.ticket_type_id, w.ticketType.id);
    assert.equal(ticket.holder_email, w.buyer.email);
    assert.equal(ticket.status, 'valid');
    assert.equal(ticket.price_cents, 2500);
    assert.equal(ticket.checked_in_at, null);
    assert.ok(ticket.transfer_count === 0, 'a ticket that was never passed on has transfer_count 0');
    sameCode(ticket.code, t.code, 'the holder reads the code the order issued');
  });

  test('T1: the holder transfers their ticket: 200 {ticket}', async () => {
    const t = w.tickets[1];
    const to = freshEmail();
    const res = await transfer(w.buyer.token, t.id, to);
    assert.ok(res.status === 200, brief(res));
    assert.deepEqual(Object.keys(res.body), ['ticket']);
    assert.equal(res.body.ticket.id, t.id);
    assert.equal(res.body.ticket.holder_email, to);
  });

  test('no token: 401 unauthenticated on both routes', async () => {
    const t = w.tickets[0];
    expectError(await api('GET', ticketPath(t.id)), 401, 'unauthenticated');
    expectError(await api('POST', transferPath(t.id), { body: { to_email: freshEmail() } }), 401, 'unauthenticated');
    await untouched(t);
  });

  test('a token the server did not issue: 401 unauthenticated on both routes', async () => {
    const t = w.tickets[0];
    expectError(await getTicket(BAD_TOKEN, t.id), 401, 'unauthenticated');
    expectError(await transfer(BAD_TOKEN, t.id, freshEmail()), 401, 'unauthenticated');
    await untouched(t);
  });

  test('a logged-out holder: 401 unauthenticated on both routes', async () => {
    const holder = await registerUser();
    const { tickets } = await buyTickets(holder.token, w.event.id, w.ticketType.id, 1);
    const out = await api('POST', '/api/auth/logout', { token: holder.token });
    assert.ok(out.status === 204, brief(out));
    expectError(await getTicket(holder.token, tickets[0].id), 401, 'unauthenticated');
    expectError(await transfer(holder.token, tickets[0].id, freshEmail()), 401, 'unauthenticated');
  });

  test('D1: no token on an unknown ticket id is 401, not 404', async () => {
    const id = randomUUID();
    expectError(await api('GET', ticketPath(id)), 401, 'unauthenticated');
    expectError(await api('POST', transferPath(id), { body: { to_email: freshEmail() } }), 401, 'unauthenticated');
  });

  test('T4: a stranger gets 404 not_found on both routes, and nothing changes', async () => {
    const t = w.tickets[0];
    const read = await getTicket(w.stranger.token, t.id);
    expectError(read, 404, 'not_found');
    assert.ok(!leaks(read, t.code), 'the 404 does not carry the code');
    const moved = await transfer(w.stranger.token, t.id, w.stranger.email);
    expectError(moved, 404, 'not_found');
    assert.ok(!leaks(moved, t.code), 'the 404 does not carry the code');
    await untouched(t);
  });

  test('T4: the org owner who is not the holder gets 404 on both routes', async () => {
    const t = w.tickets[0];
    expectError(await getTicket(w.owner.token, t.id), 404, 'not_found');
    expectError(await transfer(w.owner.token, t.id, freshEmail()), 404, 'not_found');
    expectError(await transfer(w.owner.token, t.id, w.owner.email), 404, 'not_found');
    await untouched(t);
  });

  test('T4: a staff member who is not the holder gets 404 on both routes', async () => {
    const t = w.tickets[0];
    expectError(await getTicket(w.staff.token, t.id), 404, 'not_found');
    expectError(await transfer(w.staff.token, t.id, freshEmail()), 404, 'not_found');
    await untouched(t);
  });

  test("T4: the owner of another org gets 404 on both routes", async () => {
    const t = w.tickets[0];
    const other = await registerUser();
    await createOrg(other.token);
    expectError(await getTicket(other.token, t.id), 404, 'not_found');
    expectError(await transfer(other.token, t.id, other.email), 404, 'not_found');
    await untouched(t);
  });

  test('T4: the buyer gets 404 on both routes once the ticket has been passed on', async () => {
    const t = w.tickets[2];
    const friend = await registerUser();
    await mustTransfer(w.buyer.token, t.id, friend.email);
    const read = await getTicket(w.buyer.token, t.id);
    expectError(read, 404, 'not_found');
    expectError(await transfer(w.buyer.token, t.id, freshEmail()), 404, 'not_found');
    expectError(await transfer(w.buyer.token, t.id, w.buyer.email), 404, 'not_found');
    const now = await readTicket(friend.token, t.id);
    assert.ok(now.holder_email === friend.email, 'the friend still holds it');
    assert.ok(now.transfer_count === 1, 'the refused calls did not count as transfers');
    assert.ok(!leaks(read, now.code), 'the 404 does not carry the new code');
  });

  test('T4: an unknown ticket id is 404 not_found on both routes', async () => {
    const id = randomUUID();
    expectError(await getTicket(w.buyer.token, id), 404, 'not_found');
    expectError(await transfer(w.buyer.token, id, freshEmail()), 404, 'not_found');
  });

  for (const id of ['not-a-ticket', '0', `${randomUUID()}x`, 'a'.repeat(300)]) {
    test(`T4: the malformed ticket id "${id.length > 40 ? `${id.slice(0, 12)}... (${id.length} characters)` : id}" is 404 not_found on both routes`, async () => {
      expectError(await getTicket(w.buyer.token, id), 404, 'not_found');
      expectError(await transfer(w.buyer.token, id, freshEmail()), 404, 'not_found');
    });
  }

  test('B6: the holder is matched ignoring case: a ticket sent to an address in upper case belongs to its user', async () => {
    const t = w.tickets[3];
    const friend = await registerUser();
    const res = await transfer(w.buyer.token, t.id, friend.email.toUpperCase());
    assert.ok(res.status === 200, brief(res));
    assert.equal(res.body.ticket.holder_email.toLowerCase(), friend.email);
    const now = await readTicket(friend.token, t.id);
    assert.equal(now.holder_email.toLowerCase(), friend.email);
    assert.ok((await myTickets(friend.token)).some((x) => x.id === t.id), 'the ticket is in the friend\'s /api/me/tickets');
    expectError(await getTicket(w.buyer.token, t.id), 404, 'not_found');
    const onward = await transfer(friend.token, t.id, freshEmail());
    assert.ok(onward.status === 200, brief(onward));
  });

  test('B6: a holder who registered with capital letters in their email reads and transfers their ticket', async () => {
    const email = freshEmail('rowan').toUpperCase();
    const holder = await registerUser({ email });
    const { tickets } = await buyTickets(holder.token, w.event.id, w.ticketType.id, 1);
    const now = await readTicket(holder.token, tickets[0].id);
    assert.equal(now.holder_email.toLowerCase(), email.toLowerCase());
    const moved = await transfer(holder.token, tickets[0].id, freshEmail());
    assert.ok(moved.status === 200, brief(moved));
  });

  test('a staff member who holds a ticket reads it like any holder', async () => {
    const { tickets } = await buyTickets(w.staff.token, w.event.id, w.ticketType.id, 1);
    const now = await readTicket(w.staff.token, tickets[0].id);
    assert.equal(now.holder_email, w.staff.email);
    expectError(await getTicket(w.owner.token, tickets[0].id), 404, 'not_found');
  });
});

describe('ticket routes: an imported ticket', () => {
  let w;
  let email;
  let ticketId;

  before(async () => {
    w = await transferWorld({ tickets: 1 });
    email = freshEmail('guest');
    const imported = await importCsv(w.owner.token, w.org.id, w.event.id, toCsv([HEADER, [email, 'Benedikt Aalto', 'General Admission']]));
    assert.ok(imported.status === 200 && imported.body.imported === 1, `import: ${brief(imported)}`);
    const listed = (await attendees(w.owner.token, w.org.id, w.event.id)).find((t) => t.holder_email === email);
    assert.ok(listed, 'the imported ticket is in the attendee list');
    ticketId = listed.id;
  });

  test('T4: before its holder has an account, nobody reads or transfers an imported ticket', async () => {
    for (const who of [w.owner, w.staff, w.buyer, w.stranger]) {
      expectError(await getTicket(who.token, ticketId), 404, 'not_found');
      expectError(await transfer(who.token, ticketId, who.email), 404, 'not_found');
    }
  });

  test('B6: a person who registers with the imported email reads the ticket and sees it in /api/me/tickets', async () => {
    const holder = await registerUser({ email, name: 'Benedikt Aalto' });
    const ticket = await readTicket(holder.token, ticketId);
    assert.equal(ticket.id, ticketId);
    assert.equal(ticket.order_id, null, 'D35: an imported ticket has no order');
    assert.equal(ticket.holder_email, email);
    assert.equal(ticket.event_id, w.event.id);
    assert.equal(ticket.status, 'valid');
    assert.equal(ticket.price_cents, 0);
    assert.ok(ticket.transfer_count === 0, 'never transferred');
    assert.ok(typeof ticket.code === 'string' && ticket.code.length > 0, 'the holder sees the code');
    assert.ok((await myTickets(holder.token)).some((t) => t.id === ticketId), 'listed in /api/me/tickets');

    const friend = await registerUser();
    const moved = await transfer(holder.token, ticketId, friend.email);
    assert.ok(moved.status === 200, brief(moved));
    assert.equal(moved.body.ticket.id, ticketId);
    assert.equal(moved.body.ticket.holder_email, friend.email);
    assert.equal(moved.body.ticket.order_id, null);
    assert.ok(moved.body.ticket.transfer_count === 1, 'transfer_count is 1');
    expectError(await getTicket(holder.token, ticketId), 404, 'not_found');
    const after = await readTicket(friend.token, ticketId);
    assert.equal(after.holder_email, friend.email);
  });

  test('B6 D36: an imported ticket on a draft event is readable by the person who registers with its email', async () => {
    const draft = await createEvent(w.owner.token, w.org.id, { title: 'Members Preview Night' });
    await createTicketType(w.owner.token, w.org.id, draft.id, { name: 'Preview Pass', quantity: 5 });
    const guest = freshEmail('guest');
    const imported = await importCsv(w.owner.token, w.org.id, draft.id, toCsv([HEADER, [guest, 'Yusra Lindgren', 'Preview Pass']]));
    assert.ok(imported.status === 200 && imported.body.imported === 1, `import: ${brief(imported)}`);
    const listed = (await attendees(w.owner.token, w.org.id, draft.id)).find((t) => t.holder_email === guest);
    assert.ok(listed, 'the imported ticket is in the attendee list');
    const holder = await registerUser({ email: guest });
    const ticket = await readTicket(holder.token, listed.id);
    assert.equal(ticket.event_id, draft.id);
    assert.equal(ticket.holder_email, guest);
    for (const who of [w.owner, w.staff, w.stranger]) expectError(await getTicket(who.token, listed.id), 404, 'not_found');
  });
});
