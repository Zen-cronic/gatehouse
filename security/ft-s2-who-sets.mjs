// FT-S2: who may set fee_cents and tax_rate_bps.
//
//   BASE_URL=http://localhost:8189 node security/ft-s2-who-sets.mjs
//
// Callers: no token, a buyer (no org), the owner of another org, staff in a
// team that does not cover the event, a team member and a team lead of the
// event's team, staff in no team. Refused callers get 401, 403 or 404 as for
// any other event field, and nothing changes.

import {
  addMember, addTeamMember, api, createEvent, createOrg, createTeam, createTicketType, publish, registerUser, reporter,
} from './ft-lib.mjs';

const r = reporter('FT-S2 who sets fee and tax');

const owner = await registerUser('Sofia Brandt');
const otherOwner = await registerUser('Kenji Watanabe');
const buyer = await registerUser('Lucia Ferreira');
const staffOut = await registerUser('Oskar Nilsson'); // staff in team Beta, event is in Alpha
const member = await registerUser('Dalia Haddad'); // member of Alpha
const lead = await registerUser('Marcus Bell'); // lead of Alpha
const staffNoTeam = await registerUser('Grace Adeyemi');

const org = await createOrg(owner, 'Riverside Arts');
const otherOrg = await createOrg(otherOwner, 'Summit Stage');
for (const u of [staffOut, member, lead, staffNoTeam]) await addMember(owner, org.id, u, 'staff');
const alpha = await createTeam(owner.token, org.id, 'Alpha');
const beta = await createTeam(owner.token, org.id, 'Beta');
await addTeamMember(owner.token, org.id, beta.id, staffOut.id, 'member');
await addTeamMember(owner.token, org.id, alpha.id, member.id, 'member');
await addTeamMember(owner.token, org.id, alpha.id, lead.id, 'lead');

const event = await createEvent(owner.token, org.id, { tax_rate_bps: 500, team_id: alpha.id });
const tt = await createTicketType(owner.token, org.id, event.id, { price_cents: 1000, fee_cents: 100 });
await publish(owner.token, org.id, event.id);

const current = async () => {
  const d = await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token });
  return { tax: d.body.event.tax_rate_bps, fee: d.body.ticket_types.find((t) => t.id === tt.id).fee_cents };
};

const evPath = `/api/orgs/${org.id}/events/${event.id}`;
const ttPath = `${evPath}/ticket-types/${tt.id}`;

const refused = [
  ['no token', null, [401]],
  ['buyer with no org', buyer.token, [404]],
  ['owner of another org', otherOwner.token, [404]],
  ['staff in a team that does not cover the event', staffOut.token, [404]],
];

for (const [who, token, codes] of refused) {
  const before = await current();
  const a = await api('PATCH', evPath, { token, body: { tax_rate_bps: 2500 } });
  r.check(`${who}: PATCH event tax_rate_bps`, codes.includes(a.status), `status ${a.status}`);
  const b = await api('PATCH', ttPath, { token, body: { fee_cents: 99_999 } });
  r.check(`${who}: PATCH ticket type fee_cents`, codes.includes(b.status), `status ${b.status}`);
  const c = await api('POST', `${evPath}/ticket-types`, { token, body: { name: 'Sneaky', price_cents: 0, fee_cents: 5, quantity: 1 } });
  r.check(`${who}: POST ticket type with fee_cents`, codes.includes(c.status), `status ${c.status}`);
  const after = await current();
  r.check(`${who}: nothing changed`, after.tax === before.tax && after.fee === before.fee, JSON.stringify(after));
  // Cross-tenant create of an event in the target org with a tax rate.
  const d = await api('POST', `/api/orgs/${org.id}/events`, {
    token,
    body: { title: 'Pop-up', timezone: 'America/Toronto', starts_at_local: '2027-06-01T10:00', ends_at_local: '2027-06-01T12:00', tax_rate_bps: 0 },
  });
  if (who !== 'staff in a team that does not cover the event') {
    r.check(`${who}: POST event in the org`, codes.includes(d.status), `status ${d.status}`);
  }
}

// Staff in Beta cannot create an Alpha event with a tax rate either.
const e2 = await api('POST', `/api/orgs/${org.id}/events`, {
  token: staffOut.token,
  body: { title: 'Pop-up', timezone: 'America/Toronto', starts_at_local: '2027-06-01T10:00', ends_at_local: '2027-06-01T12:00', team_id: alpha.id, tax_rate_bps: 2500 },
});
// DECISIONS.md A6: a team of the same org they do not cover is 403; 404 only for a missing or foreign team.
r.check('staff in Beta: create event in Alpha is 403 forbidden', e2.status === 403 && e2.body?.error?.code === 'forbidden', `status ${e2.status} ${e2.body?.error?.code ?? ''}`);

// The public route never edits.
const pub = await api('PATCH', `/api/events/${event.id}`, { token: buyer.token, body: { tax_rate_bps: 0 } });
r.check('public event route does not take PATCH', pub.status === 404 || pub.status === 405, `status ${pub.status}`);

// Allowed: a member and a lead of the event's team, staff in no team, the owner.
const allowed = [
  ['member of the event team', member.token, 700, 111],
  ['lead of the event team', lead.token, 800, 222],
  ['staff in no team', staffNoTeam.token, 900, 333],
  ['owner', owner.token, 1000, 444],
];
for (const [who, token, tax, fee] of allowed) {
  const a = await api('PATCH', evPath, { token, body: { tax_rate_bps: tax } });
  const b = await api('PATCH', ttPath, { token, body: { fee_cents: fee } });
  const now = await current();
  r.check(`${who}: may set tax and fee (Addendum A rule 6 / base permissions)`, a.status === 200 && b.status === 200 && now.tax === tax && now.fee === fee, `status ${a.status}/${b.status} now ${JSON.stringify(now)}`);
}

// A member who leaves the org loses the right at once.
await api('DELETE', `/api/orgs/${org.id}/members/${member.id}`, { token: owner.token });
const gone = await api('PATCH', evPath, { token: member.token, body: { tax_rate_bps: 1 } });
r.check('removed member: PATCH refused with 404', gone.status === 404, `status ${gone.status}`);

// Cancelled event: fee and tax edits are 409 event_cancelled.
const ev3 = await createEvent(owner.token, org.id, { tax_rate_bps: 100 });
const tt3 = await createTicketType(owner.token, org.id, ev3.id, { price_cents: 100, fee_cents: 1 });
await api('POST', `/api/orgs/${org.id}/events/${ev3.id}/cancel`, { token: owner.token });
const c1 = await api('PATCH', `/api/orgs/${org.id}/events/${ev3.id}`, { token: owner.token, body: { tax_rate_bps: 2 } });
const c2 = await api('PATCH', `/api/orgs/${org.id}/events/${ev3.id}/ticket-types/${tt3.id}`, { token: owner.token, body: { fee_cents: 2 } });
r.check('cancelled event: tax edit is 409 event_cancelled', c1.status === 409 && c1.body?.error?.code === 'event_cancelled', `status ${c1.status}`);
r.check('cancelled event: fee edit is 409 event_cancelled', c2.status === 409 && c2.body?.error?.code === 'event_cancelled', `status ${c2.status}`);

r.finish();
