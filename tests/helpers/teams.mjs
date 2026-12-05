// Shared fixture for the team tests (Addendum A). Everything is built through
// the API. Each call makes its own users, orgs, teams and events, so files can
// run in parallel and more than once.
//
// The tree:
//
//   Toronto (root)
//     Music
//       Jazz
//     Sports
//   Ottawa (root)
//
// Exports are a contract for other test files: add to them, never rename.
import { api, brief, uniq } from './api.mjs';
import {
  addMember, buyTickets, createEvent, createOrg, createTicketType, publishEvent, registerUser,
} from './fixtures.mjs';

export const teamsPath = (orgId) => `/api/orgs/${orgId}/teams`;
export const teamPath = (orgId, teamId) => `${teamsPath(orgId)}/${teamId}`;
export const teamMembersPath = (orgId, teamId) => `${teamPath(orgId, teamId)}/members`;
export const teamMemberPath = (orgId, teamId, userId) => `${teamMembersPath(orgId, teamId)}/${userId}`;

// The keys of `fixture.teams`.
export const TEAM_KEYS = ['toronto', 'music', 'sports', 'jazz', 'ottawa'];

// The keys of `fixture.events`, in the order the events are created. `none` is
// the event with no team.
export const EVENT_KEYS = ['toronto', 'music', 'sports', 'jazz', 'ottawa', 'none'];

// The keys of `fixture.users`.
export const USER_KEYS = [
  'owner', 'ownerInSports', 'leadToronto', 'leadMusic', 'memberMusic', 'memberSports',
  'memberJazz', 'staffNoTeam', 'leadOttawaMemberMusic',
];

// Which fixture events each fixture user can see as a member of the org
// (owners and staff in no team: all; staff in teams: the events they cover).
export const SEES = {
  owner: ['toronto', 'music', 'sports', 'jazz', 'ottawa', 'none'],
  ownerInSports: ['toronto', 'music', 'sports', 'jazz', 'ottawa', 'none'],
  leadToronto: ['toronto', 'music', 'sports', 'jazz', 'none'],
  leadMusic: ['music', 'jazz', 'none'],
  memberMusic: ['music', 'jazz', 'none'],
  memberSports: ['sports', 'none'],
  memberJazz: ['jazz', 'none'],
  staffNoTeam: ['toronto', 'music', 'sports', 'jazz', 'ottawa', 'none'],
  leadOttawaMemberMusic: ['music', 'jazz', 'ottawa', 'none'],
};

// Which fixture events each fixture user leads. Owners are not in this map:
// they keep full access by their org role.
export const LEADS = {
  leadToronto: ['toronto', 'music', 'sports', 'jazz'],
  leadMusic: ['music', 'jazz'],
  memberMusic: [],
  memberSports: [],
  memberJazz: [],
  staffNoTeam: [],
  leadOttawaMemberMusic: ['ottawa'],
};

function fail(step, res) {
  throw new Error(`${step} failed: ${brief(res)}`);
}

// Creates a team and returns it. `parentTeamId` is left out of the body when
// it is undefined, which makes a root team.
export async function createTeam(token, orgId, name, parentTeamId) {
  const body = { name };
  if (parentTeamId !== undefined) body.parent_team_id = parentTeamId;
  const res = await api('POST', teamsPath(orgId), { token, body });
  if (res.status !== 201) fail(`createTeam (${name})`, res);
  return res.body.team;
}

// Returns the response, so a test can assert on a refusal.
export function addTeamMember(token, orgId, teamId, userId, role = 'member') {
  return api('POST', teamMembersPath(orgId, teamId), { token, body: { user_id: userId, role } });
}

// Returns the response.
export function removeTeamMember(token, orgId, teamId, userId) {
  return api('DELETE', teamMemberPath(orgId, teamId, userId), { token });
}

// Adds a team member and throws when the API does not answer 201.
export async function mustAddTeamMember(token, orgId, teamId, userId, role = 'member') {
  const res = await addTeamMember(token, orgId, teamId, userId, role);
  if (res.status !== 201) fail(`addTeamMember (${role})`, res);
  return res.body;
}

// Registers a user and adds them to the org. Returns the user with `id`.
export async function addOrgUser(ownerToken, orgId, role = 'staff', name) {
  const person = await registerUser(name ? { name } : {});
  const res = await addMember(ownerToken, orgId, person.email, role);
  if (res.status !== 201) fail(`addMember (${role})`, res);
  return { ...person, id: person.user.id };
}

// A published event with one ticket type, created by `token`. `teamId` null
// or undefined makes an event with no team (the field is then not sent).
export async function createTeamEvent(token, orgId, teamId, { title, quantity = 40, price_cents = 2500 } = {}) {
  const overrides = { title: title ?? `Harbour Evening ${uniq('ev')}` };
  if (teamId) overrides.team_id = teamId;
  const draft = await createEvent(token, orgId, overrides);
  const ticketType = await createTicketType(token, orgId, draft.id, { quantity, price_cents });
  const event = await publishEvent(token, orgId, draft.id);
  return { event, ticketType };
}

// Builds the whole fixture. Options:
//   tickets     how many tickets the buyer buys on each event of the main org,
//               in one paid order per event (default 2; 0 buys nothing)
//   quantity    stock of each ticket type (default 40)
//   price_cents price of each ticket type (default 2500)
//
// Returns:
//   org, owner              the main org and its first owner (in no team)
//   teams                   { toronto, music, sports, jazz, ottawa }, each a team object
//   users                   one entry per USER_KEYS, each { user, id, token, email, password, name }
//   events                  one entry per EVENT_KEYS, each { key, teamKey, event, ticketType, order, tickets }
//                           (order is null and tickets is [] when nothing was bought)
//   buyer                   a user who is not a member of any org and holds the tickets
//   other                   { owner, org, team, event, ticketType }: a second org with its own
//                           owner, one root team and one published event on that team
export async function setupTeamOrg({ tickets = 2, quantity = 40, price_cents = 2500 } = {}) {
  const tag = uniq('t');
  const [owner, otherOwner, buyer] = await Promise.all([
    registerUser({ name: 'Marisol Etxeberria' }),
    registerUser({ name: 'Bartholomew Achterberg' }),
    registerUser({ name: 'Henrietta Vasquez' }),
  ]);
  owner.id = owner.user.id;
  otherOwner.id = otherOwner.user.id;
  buyer.id = buyer.user.id;

  const [org, otherOrg] = await Promise.all([
    createOrg(owner.token, { name: `Lakeshore Presents ${tag}` }),
    createOrg(otherOwner.token, { name: `Rideau Stageworks ${tag}` }),
  ]);

  // Teams, parents before children.
  const toronto = await createTeam(owner.token, org.id, `Toronto ${tag}`);
  const [music, sports, ottawa] = await Promise.all([
    createTeam(owner.token, org.id, `Music ${tag}`, toronto.id),
    createTeam(owner.token, org.id, `Sports ${tag}`, toronto.id),
    createTeam(owner.token, org.id, `Ottawa ${tag}`),
  ]);
  const jazz = await createTeam(owner.token, org.id, `Jazz ${tag}`, music.id);
  const teams = { toronto, music, sports, jazz, ottawa };

  // Users of the main org.
  const [ownerInSports, leadToronto, leadMusic, memberMusic, memberSports, memberJazz, staffNoTeam, leadOttawaMemberMusic] =
    await Promise.all([
      addOrgUser(owner.token, org.id, 'owner', 'Leopold Nakashima'),
      addOrgUser(owner.token, org.id, 'staff', 'Odalys Ferreira'),
      addOrgUser(owner.token, org.id, 'staff', 'Thaddeus Okonkwo'),
      addOrgUser(owner.token, org.id, 'staff', 'Rosalind Kaczmarek'),
      addOrgUser(owner.token, org.id, 'staff', 'Evander Lindholm'),
      addOrgUser(owner.token, org.id, 'staff', 'Clementine Abara'),
      addOrgUser(owner.token, org.id, 'staff', 'Ignatius Morrow'),
      addOrgUser(owner.token, org.id, 'staff', 'Seraphina Dunmore'),
    ]);
  const users = {
    owner, ownerInSports, leadToronto, leadMusic, memberMusic, memberSports, memberJazz, staffNoTeam, leadOttawaMemberMusic,
  };

  // Team memberships, all added by the owner. One user at a time per call, so
  // no two adds touch the same user at once.
  await Promise.all([
    mustAddTeamMember(owner.token, org.id, sports.id, ownerInSports.id, 'member'),
    mustAddTeamMember(owner.token, org.id, toronto.id, leadToronto.id, 'lead'),
    mustAddTeamMember(owner.token, org.id, music.id, leadMusic.id, 'lead'),
    mustAddTeamMember(owner.token, org.id, music.id, memberMusic.id, 'member'),
    mustAddTeamMember(owner.token, org.id, sports.id, memberSports.id, 'member'),
    mustAddTeamMember(owner.token, org.id, jazz.id, memberJazz.id, 'member'),
    mustAddTeamMember(owner.token, org.id, ottawa.id, leadOttawaMemberMusic.id, 'lead'),
  ]);
  await mustAddTeamMember(owner.token, org.id, music.id, leadOttawaMemberMusic.id, 'member');

  // Events of the main org, created one after the other so the list order is
  // EVENT_KEYS.
  const titles = {
    toronto: 'Waterfront Night Market',
    music: 'Strings on the Pier',
    sports: 'Island Regatta Day',
    jazz: 'Late Set at the Boathouse',
    ottawa: 'Canal Lantern Skate',
    none: 'Volunteer Appreciation Supper',
  };
  const events = {};
  for (const key of EVENT_KEYS) {
    const teamKey = key === 'none' ? null : key;
    const made = await createTeamEvent(owner.token, org.id, teamKey ? teams[teamKey].id : null, {
      title: `${titles[key]} ${tag}`, quantity, price_cents,
    });
    events[key] = { key, teamKey, ...made, order: null, tickets: [] };
  }

  if (tickets > 0) {
    await Promise.all(EVENT_KEYS.map(async (key) => {
      const bought = await buyTickets(buyer.token, events[key].event.id, events[key].ticketType.id, tickets);
      events[key].order = bought.order;
      events[key].tickets = bought.tickets;
    }));
  }

  // The second org: its own owner, one root team and one published event on it.
  const otherTeam = await createTeam(otherOwner.token, otherOrg.id, `Kingston ${tag}`);
  const otherEvent = await createTeamEvent(otherOwner.token, otherOrg.id, otherTeam.id, {
    title: `Limestone Folk Night ${tag}`, quantity, price_cents,
  });

  return {
    org,
    owner,
    teams,
    users,
    events,
    buyer,
    other: { owner: otherOwner, org: otherOrg, team: otherTeam, ...otherEvent },
  };
}
