// C20: first team. (a) A lead and an owner add the same user, who is in no
// team, to two teams of the lead's subtree at once. (b) The owner adds one user
// to one team 20 times at once.
// Pass: (a) a lead never succeeds in giving a user their first team: when the
// lead's add answers 201, the owner's add must also have answered 201 (so the
// user already had a team); (b) one 201 and the rest 409 already_member.
import { code, createOrg, registerUsers, requireRoutes, runRounds, show, tally, together } from '../lib.mjs';
import { TEAM_ROUTES, addOrgUsers, addTeamMember, createTeam, mustAddTeamMember, teamsOf } from '../teams-lib.mjs';

const ID = 'C20';
await requireRoutes(ID, TEAM_ROUTES);
const [owner] = await registerUsers(1);

await runRounds(ID, async () => {
  const org = await createOrg(owner.token);
  const root = await createTeam(owner.token, org.id, 'Toronto Programming');
  const t1 = await createTeam(owner.token, org.id, 'Music Desk', root.id);
  const t2 = await createTeam(owner.token, org.id, 'Sports Desk', root.id);
  const [lead, user, other] = await addOrgUsers(owner.token, org.id, 3);
  await mustAddTeamMember(owner.token, org.id, root.id, lead.id, 'lead');
  const repro = [];

  const [byLead, byOwner] = await together([
    () => addTeamMember(lead.token, org.id, t1.id, user.id, 'member'),
    () => addTeamMember(owner.token, org.id, t2.id, user.id, 'member'),
  ]);
  if (byLead.status === 201 && byOwner.status !== 201) repro.push(`the lead gave the user their first team: lead ${show(byLead)}; owner ${show(byOwner)}`);
  if (![201, 403].includes(byLead.status) || byOwner.status !== 201) repro.push(`(a) answers: lead ${byLead.status} ${code(byLead) || ''}, owner ${byOwner.status} ${code(byOwner) || ''}`);

  const res = await together(Array.from({ length: 20 }, () => () => addTeamMember(owner.token, org.id, t1.id, other.id, 'member')));
  const ok = res.filter((r) => r.status === 201).length;
  const dup = res.filter((r) => r.status === 409 && code(r) === 'already_member').length;
  if (ok !== 1 || dup !== 19) repro.push(`(b) 20 x POST /api/orgs/${org.id}/teams/${t1.id}/members {"user_id":"<user>","role":"member"} at once: ${JSON.stringify(tally(res))}`);
  const teams = await teamsOf(owner.token, org.id, other.id);
  if (teams.length !== 1) repro.push(`(b) the user is in ${teams.length} teams afterwards`);
  return { ok: !repro.length, numbers: { lead_add: tally([byLead]), repeated_add: tally(res) }, repro };
});
