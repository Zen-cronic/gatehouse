// Adds the Addendum A profile to the base seed (run load/seed.mjs first):
// a team tree in the seeded org (3 roots, 5 levels deep, 39 teams), each of the
// 100 events assigned to a team or to none (every tenth has none), and 30
// staff: leads at every level, members at every level, some in two teams,
// five in none. Everything goes through the public API as the org owner.
// Adds `teams` to load/.seed.json: the tree, the event-to-team map, and per
// staff user their token, teams, and the events they cover and lead.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { api, show } from './lib.mjs';
import { addOrgUsers, createTeam, mustAddTeamMember, setEventTeam, teamName } from './teams-lib.mjs';

const FILE = fileURLToPath(new URL('./.seed.json', import.meta.url));
const seed = JSON.parse(readFileSync(FILE, 'utf8'));
const owner = seed.owner.token;
const orgId = seed.org_id;
const t0 = Date.now();

// The tree: 3 roots; each root 2 children; each of those 2; each level-3 team
// one child; every other level-4 team one child. 3 + 6 + 12 + 12 + 6 = 39.
const teams = [];
async function add(level, parent) {
  const t = await createTeam(owner, orgId, teamName(level), parent?.id);
  const node = { id: t.id, parent: parent?.id ?? null, level, children: [] };
  if (parent) parent.children.push(node);
  teams.push(node);
  return node;
}
const roots = [];
for (let r = 0; r < 3; r++) {
  const root = await add(1, null);
  roots.push(root);
  for (let a = 0; a < 2; a++) {
    const l2 = await add(2, root);
    for (let b = 0; b < 2; b++) {
      const l3 = await add(3, l2);
      const l4 = await add(4, l3);
      if (b === 0) await add(5, l4);
    }
  }
}
console.log(`made ${teams.length} teams, deepest level ${Math.max(...teams.map((t) => t.level))}`);

// Events: every tenth has no team, the rest go round the tree.
const eventTeam = {};
for (let i = 0; i < seed.events.length; i++) {
  const ev = seed.events[i];
  const team = i % 10 === 0 ? null : teams[i % teams.length];
  eventTeam[ev.id] = team ? team.id : null;
  if (team) {
    const res = await setEventTeam(owner, orgId, ev.id, team.id);
    if (res.status !== 200) throw new Error(`assigning an event to a team failed: ${show(res)}`);
  }
}

// Staff.
const staff = await addOrgUsers(owner, orgId, 30, 'staff');
const byLevel = (root, level) => {
  let node = root;
  while (node.level < level) node = node.children[0];
  return node;
};
const plan = [];
for (let level = 1; level <= 5; level++) plan.push([{ team: byLevel(roots[0], level), role: 'lead' }]); // s0..s4
for (let level = 1; level <= 5; level++) { // s5..s9: leads in the other roots, three also members elsewhere
  const entry = [{ team: byLevel(roots[1 + (level % 2)], level), role: 'lead' }];
  if (level <= 3) entry.push({ team: teams[(level * 7) % teams.length], role: 'member' });
  plan.push(entry);
}
for (let i = 0; i < 15; i++) { // s10..s24: members at every level; s15..s19 in two teams
  const entry = [{ team: teams[(i * 5 + 3) % teams.length], role: 'member' }];
  if (i >= 5 && i < 10) entry.push({ team: teams[(i * 11 + 1) % teams.length], role: 'member' });
  plan.push(entry);
}
for (let i = 0; i < 5; i++) plan.push([]); // s25..s29: in no team
// One role per team: a second pick that lands on the same team moves to the next one.
for (const entry of plan) {
  if (entry.length === 2 && entry[1].team === entry[0].team) entry[1] = { ...entry[1], team: teams[(teams.indexOf(entry[0].team) + 1) % teams.length] };
}
for (let i = 0; i < staff.length; i++) {
  for (const m of plan[i]) await mustAddTeamMember(owner, orgId, m.team.id, staff[i].id, m.role);
}

// What each staff user covers and leads.
const subtree = (node) => [node.id, ...node.children.flatMap(subtree)];
const byId = new Map(teams.map((t) => [t.id, t]));
const staffOut = staff.map((u, i) => {
  const memberships = plan[i].map((m) => ({ team: m.team.id, role: m.role, level: m.team.level }));
  const coverTeams = new Set(memberships.flatMap((m) => subtree(byId.get(m.team))));
  const leadTeams = new Set(memberships.filter((m) => m.role === 'lead').flatMap((m) => subtree(byId.get(m.team))));
  const events = Object.keys(eventTeam);
  const covers = memberships.length ? events.filter((e) => eventTeam[e] === null || coverTeams.has(eventTeam[e])) : events;
  const leads = events.filter((e) => eventTeam[e] !== null && leadTeams.has(eventTeam[e]));
  return { id: u.id, token: u.token, memberships, covers, leads };
});

const check = await api('GET', `/api/orgs/${orgId}/teams?limit=100`, { token: owner });
seed.teams = {
  tree: teams.map(({ id, parent, level }) => ({ id, parent, level })),
  event_team: eventTeam,
  staff: staffOut,
};
writeFileSync(FILE, JSON.stringify(seed));
const leads = staffOut.filter((s) => s.leads.length);
console.log(`made: ${teams.length} teams (levels 1 to 5), ${Object.values(eventTeam).filter(Boolean).length} events in teams and ${Object.values(eventTeam).filter((v) => !v).length} in none, 30 staff (${leads.length} leads, ${staffOut.filter((s) => s.memberships.length > 1).length} in two teams, ${staffOut.filter((s) => !s.memberships.length).length} in none); team list answers ${check.status} with ${check.body?.items?.length} items`);
console.log(`updated ${FILE} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
