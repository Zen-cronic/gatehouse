// Regression (security pass finding T1): a staff member whose teams do not
// cover an event, who bought a ticket for it and passed it on, must not keep
// seeing the new code on their own order reads. Addendum A: staff in teams
// only see the events they cover; a buyer who is not the holder gets no code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { registerUser, createOrg, buyTickets } from '../helpers/fixtures.mjs';
import { createTeam, mustAddTeamMember, addOrgUser, createTeamEvent } from '../helpers/teams.mjs';

test('T1: staff outside the event\'s team see no code of a ticket they passed on', async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const covered = await createTeam(owner.token, org.id, 'Lakeshore Crew');
  const sibling = await createTeam(owner.token, org.id, 'Danforth Crew');
  const { event, ticketType } = await createTeamEvent(owner.token, org.id, covered.id);
  const staff = await addOrgUser(owner.token, org.id, 'staff', 'Odalys Fenwick-Mbeki');
  await mustAddTeamMember(owner.token, org.id, sibling.id, staff.id);
  const inTeam = await addOrgUser(owner.token, org.id, 'staff', 'Teodor Achterberg');
  await mustAddTeamMember(owner.token, org.id, covered.id, inTeam.id);

  const { order, tickets } = await buyTickets(staff.token, event.id, ticketType.id, 1);
  const friend = await registerUser();
  const tr = await api('POST', `/api/tickets/${tickets[0].id}/transfer`, {
    token: staff.token,
    body: { to_email: friend.email },
  });
  assert.equal(tr.status, 200);

  const detail = await api('GET', `/api/orders/${order.id}`, { token: staff.token });
  assert.equal(detail.status, 200);
  assert.equal('code' in detail.body.tickets[0], false, 'order detail');
  const list = await api('GET', '/api/me/orders?limit=100', { token: staff.token });
  const item = list.body.items.find((o) => o.id === order.id);
  assert.equal('code' in item.tickets[0], false, 'order list');

  // Staff who cover the event, and the owner, still see it.
  for (const token of [inTeam.token, owner.token]) {
    const view = await api('GET', `/api/orders/${order.id}`, { token });
    assert.equal(view.status, 200);
    assert.equal(typeof view.body.tickets[0].code, 'string');
  }
});
