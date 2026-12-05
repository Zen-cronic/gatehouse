// C14: last team. Two leads remove one user from that user's last two teams at
// the same instant. Pass: the user is never left in no team by leads (at most
// one removal succeeds, the other 403); no 5xx.
import { createOrg, registerUsers, requireRoutes, runRounds, show, tally, together } from '../lib.mjs';
import { TEAM_ROUTES, addOrgUsers, createTeam, mustAddTeamMember, removeTeamMember, teamsOf } from '../teams-lib.mjs';

const ID = 'C14';
await requireRoutes(ID, TEAM_ROUTES);
const [owner] = await registerUsers(1);

await runRounds(ID, async () => {
  const org = await createOrg(owner.token);
  const root = await createTeam(owner.token, org.id, 'Toronto Programming');
  const a = await createTeam(owner.token, org.id, 'Music Desk', root.id);
  const b = await createTeam(owner.token, org.id, 'Sports Desk', root.id);
  const [lead1, lead2, user] = await addOrgUsers(owner.token, org.id, 3);
  await mustAddTeamMember(owner.token, org.id, root.id, lead1.id, 'lead');
  await mustAddTeamMember(owner.token, org.id, root.id, lead2.id, 'lead');
  await mustAddTeamMember(owner.token, org.id, a.id, user.id, 'member');
  await mustAddTeamMember(owner.token, org.id, b.id, user.id, 'member');
  const res = await together([
    () => removeTeamMember(lead1.token, org.id, a.id, user.id),
    () => removeTeamMember(lead2.token, org.id, b.id, user.id),
  ]);
  const left = await teamsOf(owner.token, org.id, user.id);
  const removed = res.filter((r) => r.status === 204).length;
  const repro = [];
  if (left.length === 0) repro.push(`the user is in no team after two leads removed them from teams A and B at once: ${res.map((r) => show(r)).join(' ; ')}`);
  if (removed > 1) repro.push(`both removals answered 204`);
  if (res.some((r) => r.status >= 500 || r.status === 0)) repro.push(`5xx: ${res.map((r) => show(r)).join(' ; ')}`);
  return { ok: !repro.length, numbers: { responses: tally(res), teams_left: left.length }, repro };
});
