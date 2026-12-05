// Addendum B with Addendum A (B7): the two ticket routes are holder routes.
// Teams neither take a holder's ticket away nor open someone else's ticket.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { paid, teamWorld } from '../helpers/team-money.mjs';
import { attendeeOf, freshEmail, getTicket, mustTransfer, readTicket, sameCode, transfer } from '../helpers/transfers.mjs';

describe('ticket routes and teams', () => {
  let w;

  before(async () => {
    w = await teamWorld({ tickets: 0 });
  });

  test('B7 rule 9: staff in a team read and transfer a ticket they hold on an event they cannot see', async () => {
    const me = w.users.memberSports;
    const p = await paid(w, 'ottawa', 1, me);
    const [t] = p.tickets;
    const now = await readTicket(me.token, t.id);
    assert.equal(now.holder_email, me.email);
    sameCode(now.code, t.code, 'the holder reads their code');
    const moved = await mustTransfer(me.token, t.id, w.users.memberJazz.email);
    assert.equal(moved.holder_email, w.users.memberJazz.email);
    const theirs = await readTicket(w.users.memberJazz.token, t.id);
    assert.ok(theirs.transfer_count === 1, 'the new holder, who cannot see the event either, reads the ticket');
    expectError(await getTicket(me.token, t.id), 404, 'not_found');
  });

  test('B7: a lead of the event, staff who cover it and an owner in a team get 404 on a ticket they do not hold', async () => {
    const p = await paid(w, 'music', 1);
    const [t] = p.tickets;
    for (const who of ['leadMusic', 'leadToronto', 'memberMusic', 'staffNoTeam', 'ownerInSports', 'owner']) {
      expectError(await getTicket(w.users[who].token, t.id), 404, 'not_found');
      expectError(await transfer(w.users[who].token, t.id, freshEmail()), 404, 'not_found');
    }
    const still = await readTicket(p.buyer.token, t.id);
    assert.ok(still.transfer_count === 0 && still.holder_email === p.buyer.email, 'nothing changed');
  });

  test('B7 rule 8: after a transfer, staff who cover the event see the new holder and code; staff who do not cover it get 404', async () => {
    const p = await paid(w, 'music', 1);
    const [t] = p.tickets;
    const to = freshEmail();
    await mustTransfer(p.buyer.token, t.id, to);
    const { event } = w.events.music;
    const asOwner = await attendeeOf(w.owner.token, w.org.id, event.id, t.id);
    const asMember = await attendeeOf(w.users.memberMusic.token, w.org.id, event.id, t.id);
    assert.equal(asMember.holder_email, to);
    sameCode(asMember.code, asOwner.code, 'staff who cover the event see the new code');
    const hidden = await getTicket(w.users.memberSports.token, t.id);
    expectError(hidden, 404, 'not_found');
    const list = await api('GET', `/api/orgs/${w.org.id}/events/${event.id}/attendees`, { token: w.users.memberSports.token });
    expectError(list, 404, 'not_found');
    assert.ok(!String(list.text).includes(asOwner.code), 'the 404 does not carry the code');
  });
});
