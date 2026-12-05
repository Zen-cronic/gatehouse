// Addendum A, "Events and teams": a user who leads two separate root teams leads
// both the event's current team and the new one, so they may move the event.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { createEvent } from '../helpers/fixtures.mjs';
import { createTeam, mustAddToTeam, orgWithStaff } from '../teams/_teams.mjs';

test('a lead of two separate root teams moves an event from one to the other: 200, and a reread shows the new team', async () => {
  const { owner, org, staff } = await orgWithStaff(1, 'Bathurst Street Collective');
  const [lead] = staff;
  const toronto = await createTeam(owner.token, org.id, 'Toronto');
  const ottawa = await createTeam(owner.token, org.id, 'Ottawa');
  await mustAddToTeam(owner.token, org.id, toronto.id, lead.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, ottawa.id, lead.user.id, 'lead');
  const event = await createEvent(owner.token, org.id, { title: 'Winter Market Night', team_id: toronto.id });
  const path = `/api/orgs/${org.id}/events/${event.id}`;
  const res = await api('PATCH', path, { token: lead.token, body: { team_id: ottawa.id } });
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body?.event?.team_id, ottawa.id, brief(res));
  const reread = await api('GET', path, { token: owner.token });
  assert.equal(reread.status, 200, brief(reread));
  assert.equal(reread.body?.event?.team_id, ottawa.id, brief(reread));
});
