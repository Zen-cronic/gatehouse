// Addendum A: team roles belong to one org. A lead in one org is plain staff in another.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { addMember } from '../helpers/fixtures.mjs';
import { brief, getLedger, teamWorld } from '../helpers/team-money.mjs';

let w;
let lead;

// The Music lead of org A joins org B (the fixture's second org) as staff in no team.
before(async () => {
  w = await teamWorld({ tickets: 0 });
  lead = w.users.leadMusic;
  const added = await addMember(w.other.owner.token, w.other.org.id, lead.email, 'staff');
  assert.equal(added.status, 201, `add to org B: ${brief(added)}`);
});

test('rule 3: in org B, where they are in no team, the lead of org A sees a team-owned event', async () => {
  const res = await api('GET', `/api/orgs/${w.other.org.id}/events/${w.other.event.id}`, { token: lead.token });
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.event.team_id, w.other.team.id, 'the event belongs to a team of org B');
});

test('A9: in org B the lead of org A gets 403 on the ledger, and 200 in org A', async () => {
  expectError(await getLedger(lead.token, w.other.org.id), 403, 'forbidden');
  const own = await getLedger(lead.token, w.org.id);
  assert.equal(own.status, 200, brief(own));
});

test('A11: in org B the lead of org A gets 403 on the webhook routes', async () => {
  expectError(await api('GET', `/api/orgs/${w.other.org.id}/webhooks`, { token: lead.token }), 403, 'forbidden');
});

test('rule 4: in org A the same user still sees only what they cover', async () => {
  expectError(await api('GET', `/api/orgs/${w.org.id}/events/${w.events.sports.event.id}`, { token: lead.token }), 404, 'not_found');
});
