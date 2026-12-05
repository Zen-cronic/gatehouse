// C15: tree races. (a) Two moves at once that each are valid alone but
// together make a cycle (X under Y, Y under X). (b) Two moves at once that
// together pass level 5 (Q under P3 makes Q2 level 5; S under Q2 makes S
// level 3 alone, level 6 with the first). (c) A delete racing a child created
// under the same team. Pass: the tree is valid afterwards (no cycle, no level 6,
// no child of a deleted team); no 5xx.
import { api, createOrg, registerUsers, requireRoutes, runRounds, show, tally, together } from '../lib.mjs';
import { TEAM_ROUTES, allTeams, createTeam, moveTeam, teamPath, teamsPath, treeProblems } from '../teams-lib.mjs';

const ID = 'C15';
await requireRoutes(ID, TEAM_ROUTES);
const [owner] = await registerUsers(1);

await runRounds(ID, async () => {
  const org = await createOrg(owner.token);
  const t = (name, parent) => createTeam(owner.token, org.id, name, parent);
  const x = await t('Ottawa Programming');
  const y = await t('Kingston Programming');
  const p1 = await t('Toronto Programming');
  const p2 = await t('Music Desk', p1.id);
  const p3 = await t('Jazz Crew', p2.id);
  const q = await t('Hamilton Programming');
  const q2 = await t('Film Desk', q.id);
  const s = await t('Guelph Programming');
  const z = await t('Markets Desk', p1.id);
  const res = await together([
    () => moveTeam(owner.token, org.id, x.id, y.id),
    () => moveTeam(owner.token, org.id, y.id, x.id),
    () => moveTeam(owner.token, org.id, q.id, p3.id),
    () => moveTeam(owner.token, org.id, s.id, q2.id),
    () => api('DELETE', teamPath(org.id, z.id), { token: owner.token }),
    () => api('POST', teamsPath(org.id), { token: owner.token, body: { name: 'Youth Unit', parent_team_id: z.id } }),
  ]);
  const teams = await allTeams(owner.token, org.id);
  const repro = treeProblems(teams);
  if (repro.length) repro.unshift(`moves X under Y, Y under X, Q under P3, S under Q2, delete Z and create a child of Z, all at once: ${res.map((r) => `${r.method} ${r.status}`).join(', ')}`);
  if (res.some((r) => r.status >= 500 || r.status === 0)) repro.push(`5xx: ${res.filter((r) => r.status >= 500).map((r) => show(r)).join(' ; ')}`);
  return { ok: !repro.length, numbers: { responses: tally(res) }, repro };
});
