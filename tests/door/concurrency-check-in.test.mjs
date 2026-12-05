// Parallel check-ins: one ticket is admitted exactly once.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buyTickets, registerUser } from '../helpers/fixtures.mjs';
import { TS, allAttendees, checkIn, refundTickets, setupDoor } from '../helpers/door.mjs';

function tally(results) {
  const counts = {};
  for (const r of results) {
    const key = r.status === 200 ? '200' : `${r.status} ${r.body?.error?.code}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

describe('concurrent check-in', () => {
  let ctx;
  let buyers;

  before(async () => {
    ctx = await setupDoor({ quantity: 60 });
    buyers = [];
    for (let i = 0; i < 4; i += 1) {
      const buyer = await registerUser();
      buyers.push({ buyer, ...(await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 10)) });
    }
  });

  test('25 parallel check-ins of one ticket: exactly one 200, the rest 409 already_checked_in', async () => {
    const code = buyers[0].tickets[0].code;
    const results = await Promise.all(
      Array.from({ length: 25 }, () => checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, code)),
    );
    assert.deepEqual(tally(results), { 200: 1, '409 already_checked_in': 24 });
    const winner = results.find((r) => r.status === 200);
    assert.equal(winner.body.ticket.status, 'checked_in');
    assert.match(winner.body.ticket.checked_in_at, TS);
  });

  test('an owner and a staff member scanning one code at the same moment: exactly one 200', async () => {
    for (const ticket of buyers[0].tickets.slice(1, 6)) {
      const results = await Promise.all([
        checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, ticket.code),
        checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, ticket.code),
        checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, ticket.code),
        checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, ticket.code),
      ]);
      assert.deepEqual(tally(results), { 200: 1, '409 already_checked_in': 3 });
    }
  });

  test('ten different tickets checked in at once, each scanned twice: every ticket is admitted once', async () => {
    const tickets = buyers[1].tickets;
    const results = await Promise.all(
      tickets.flatMap((t) => [
        checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, t.code),
        checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, t.code),
      ]),
    );
    assert.deepEqual(tally(results), { 200: 10, '409 already_checked_in': 10 });
    const admitted = results.filter((r) => r.status === 200).map((r) => r.body.ticket.id).sort();
    assert.deepEqual(admitted, tickets.map((t) => t.id).sort());
    const listed = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    for (const t of tickets) {
      const row = listed.find((a) => a.id === t.id);
      assert.equal(row.status, 'checked_in');
      assert.match(row.checked_in_at, TS);
    }
  });

  test('a check-in racing a refund of the same ticket: exactly one of the two wins', async () => {
    const { order, tickets } = buyers[2];
    for (const ticket of tickets.slice(0, 6)) {
      const [door, refund] = await Promise.all([
        checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, ticket.code),
        refundTickets(ctx.owner.token, ctx.org.id, order.id, [ticket.id]),
      ]);
      const outcome = `${door.status} ${door.body?.error?.code ?? ''}|${refund.status} ${refund.body?.error?.code ?? ''}`;
      assert.ok(
        outcome === '200 |409 ticket_checked_in' || outcome === '409 ticket_void|201 ',
        `expected one winner, got check-in ${door.status} ${door.text} and refund ${refund.status} ${refund.text}`,
      );
      const row = (await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id)).find((a) => a.id === ticket.id);
      assert.equal(row.status, door.status === 200 ? 'checked_in' : 'void');
    }
  });

  test('a late scan after a parallel burst still answers 409 already_checked_in', async () => {
    const code = buyers[3].tickets[0].code;
    await Promise.all(Array.from({ length: 10 }, () => checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, code)));
    const late = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, code);
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, 'already_checked_in');
  });
});
