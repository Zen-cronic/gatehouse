// R1 (reviewer scenario): two leads of the same team add each other to its two
// child teams at the same moment, 15 rounds. Each request locks the caller's
// org membership and the target's, in opposite orders, so a lock-order problem
// shows as a deadlock: a 5xx, or a request held for about a second while the
// database detects it. Pass: every answer is 201 (or a 4xx the rules give), no
// 5xx, and no request slower than 500 ms.
import { createOrg, registerUsers, requireRoutes, runRounds, show, tally, together } from '../lib.mjs';
import { TEAM_ROUTES, addOrgUsers, addTeamMember, createTeam, mustAddTeamMember } from '../teams-lib.mjs';

const ID = 'R1';
await requireRoutes(ID, TEAM_ROUTES);
const [owner] = await registerUsers(1);

await runRounds(ID, async () => {
  const org = await createOrg(owner.token);
  const root = await createTeam(owner.token, org.id, 'Toronto Programming');
  const t1 = await createTeam(owner.token, org.id, 'Music Desk', root.id);
  const t2 = await createTeam(owner.token, org.id, 'Sports Desk', root.id);
  const [a, b] = await addOrgUsers(owner.token, org.id, 2);
  await mustAddTeamMember(owner.token, org.id, root.id, a.id, 'lead');
  await mustAddTeamMember(owner.token, org.id, root.id, b.id, 'lead');
  const res = await together([
    () => addTeamMember(a.token, org.id, t1.id, b.id, 'member'),
    () => addTeamMember(b.token, org.id, t2.id, a.id, 'member'),
  ]);
  const repro = [];
  if (res.some((r) => r.status >= 500 || r.status === 0)) repro.push(`5xx: ${res.map((r) => show(r)).join(' ; ')}`);
  const slow = res.filter((r) => r.ms > 500);
  if (slow.length) repro.push(`lead A adds lead B to Music and lead B adds lead A to Sports at once: ${res.map((r) => `${r.status} in ${Math.round(r.ms)} ms`).join(', ')}`);
  return { ok: !repro.length, numbers: { responses: tally(res), slowest_ms: Math.round(Math.max(...res.map((r) => r.ms))) }, repro };
}, { rounds: Number(process.env.R1_ROUNDS || 15) });
