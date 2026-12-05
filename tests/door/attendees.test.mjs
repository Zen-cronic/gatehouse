// The attendee list: holder, status, order of items and the ?q= search.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq } from '../helpers/api.mjs';
import { buyTickets, createEvent, createTicketType, registerUser } from '../helpers/fixtures.mjs';
import {
  HEADER, TICKET_KEYS, TS, allAttendees, assertKeys, checkIn, importCsv, listAttendees, refundTickets, setupDoor, toCsv,
} from '../helpers/door.mjs';

describe('attendee list', () => {
  let ctx;
  let buyer;
  let bought;
  const tag = uniq('q').replaceAll('-', '');
  const guests = {
    plain: [`${tag}.ansel@example.org`, `Ansel Varga ${tag}`, 'General Admission'],
    percent: [`${tag}.bettina@example.org`, `Bettina 100% Kowalczyk ${tag}`, 'General Admission'],
    underscore: [`${tag}.caspian@example.org`, `Caspian_Adeyemi ${tag}`, 'General Admission'],
    spaced: [`${tag}.delphine@example.org`, `Caspian Adeyemi ${tag}`, 'General Admission'],
  };
  const search = (q) => listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, `?q=${encodeURIComponent(q)}`);
  const emails = (res) => res.body.items.map((a) => a.holder_email).sort();

  before(async () => {
    ctx = await setupDoor({ quantity: 40 });
    buyer = await registerUser({ name: 'Henrik Soderlund' });
    bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 3);
    const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, ...Object.values(guests)]));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.imported, 4, res.text);
  });

  test('D35: items are tickets with the holder, the status and ticket_type_name', async () => {
    const res = await listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(res.status, 200, res.text);
    assert.ok(Array.isArray(res.body.items));
    assert.equal(res.body.items.length, 7);
    assert.equal(res.body.next_cursor, null);
    for (const item of res.body.items) {
      assertKeys(item, [...TICKET_KEYS, 'ticket_type_name'], 'attendee');
      assert.equal(item.event_id, ctx.event.id);
      assert.equal(item.ticket_type_name, 'General Admission');
      assert.equal(item.status, 'valid');
      assert.match(item.created_at, TS);
    }
    const mine = res.body.items.filter((a) => a.order_id === bought.order.id);
    assert.deepEqual(mine.map((a) => a.id).sort(), bought.tickets.map((t) => t.id).sort());
    for (const item of mine) {
      assert.equal(item.holder_email, buyer.email);
      assert.equal(item.price_cents, 2500);
    }
  });

  test('D35: imported tickets have order_id null, price_cents 0 and the holder from the file', async () => {
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    const row = items.find((a) => a.holder_email === guests.plain[0]);
    assert.ok(row, 'the imported guest is listed');
    assert.equal(row.holder_name, guests.plain[1]);
    assert.equal(row.order_id, null);
    assert.equal(row.price_cents, 0);
    assert.equal(row.ticket_type_id, ctx.ticketType.id);
  });

  test('items come oldest first', async () => {
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    const lastBought = Math.max(...bought.tickets.map((t) => items.findIndex((a) => a.id === t.id)));
    const firstImported = Math.min(...Object.values(guests).map((g) => items.findIndex((a) => a.holder_email === g[0])));
    assert.ok(lastBought < firstImported, 'bought tickets were created before the imported ones');
    const times = items.map((a) => Date.parse(a.created_at));
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
  });

  test('a staff member reads the same list', async () => {
    const res = await listAttendees(ctx.staff.token, ctx.org.id, ctx.event.id);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.items.length, 7);
  });

  test('q matches a case-insensitive substring of the holder name', async () => {
    const res = await search(`aNSEL vARGA ${tag}`.toUpperCase());
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(emails(res), [guests.plain[0]]);
    const part = await search('nsel Var');
    assert.deepEqual(emails(part), [guests.plain[0]]);
  });

  test('q matches a case-insensitive substring of the holder email', async () => {
    const res = await search(`${tag}.BETT`.toUpperCase());
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(emails(res), [guests.percent[0]]);
    const byBuyer = await search(buyer.email.slice(0, -4).toUpperCase());
    assert.equal(byBuyer.body.items.length, 3);
    assert.ok(byBuyer.body.items.every((a) => a.holder_email === buyer.email));
  });

  test('q with no match returns an empty list', async () => {
    const res = await search(`nobody-${uniq('none')}`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body, { items: [], next_cursor: null });
  });

  test('a percent sign in q is matched literally', async () => {
    const res = await search('%');
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(emails(res), [guests.percent[0]]);
    const mixed = await search('100% K');
    assert.deepEqual(emails(mixed), [guests.percent[0]]);
    const wild = await search('Ansel%Varga');
    assert.deepEqual(emails(wild), []);
  });

  test('an underscore in q is matched literally', async () => {
    const res = await search('_');
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(emails(res), [guests.underscore[0]]);
    const exact = await search('caspian_adeyemi');
    assert.deepEqual(emails(exact), [guests.underscore[0]]);
    const spaced = await search('Caspian Adeyemi');
    assert.deepEqual(emails(spaced), [guests.spaced[0]]);
  });

  test('the status follows a check-in and a refund', async () => {
    const [a, b] = bought.tickets;
    const door = await checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, a.code);
    assert.equal(door.status, 200, door.text);
    const refund = await refundTickets(ctx.owner.token, ctx.org.id, bought.order.id, [b.id]);
    assert.equal(refund.status, 201, refund.text);
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    const seenA = items.find((x) => x.id === a.id);
    assert.equal(seenA.status, 'checked_in');
    assert.equal(seenA.checked_in_at, door.body.ticket.checked_in_at);
    assert.equal(items.find((x) => x.id === b.id).status, 'void');
  });

  test('an event with no tickets has an empty list, and lists only its own tickets', async () => {
    const other = await createEvent(ctx.owner.token, ctx.org.id, { title: 'Winter Choir Recital' });
    await createTicketType(ctx.owner.token, ctx.org.id, other.id);
    const res = await listAttendees(ctx.owner.token, ctx.org.id, other.id);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body, { items: [], next_cursor: null });
  });
});
