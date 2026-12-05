// C11: last owner. Two owners demote each other at once, 20 rounds.
// Pass: the org always has an owner; never both demotions succeed; no 5xx.
import { api, createOrg, listAll, registerUsers, requireRoutes, runRounds, show, tally, together } from '../lib.mjs';

const ID = 'C11';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['PATCH', `/api/orgs/${ZERO}/members/${ZERO}`]]);

const [a, b] = await registerUsers(2);

await runRounds(ID, async () => {
  const org = await createOrg(a.token);
  const add = await api('POST', `/api/orgs/${org.id}/members`, { token: a.token, body: { email: b.email, role: 'owner' } });
  if (add.status !== 201) return { ok: false, repro: [show(add)] };
  const res = await together([
    () => api('PATCH', `/api/orgs/${org.id}/members/${b.user.id}`, { token: a.token, body: { role: 'staff' } }),
    () => api('PATCH', `/api/orgs/${org.id}/members/${a.user.id}`, { token: b.token, body: { role: 'staff' } }),
  ]);
  const members = await listAll(a.token, `/api/orgs/${org.id}/members`);
  const owners = members.filter((m) => m.role === 'owner').length;
  const repro = [];
  if (owners < 1) repro.push(`no owner left after both PATCH .../members/{other} {"role":"staff"} at once: ${res.map((r) => show(r)).join(' ; ')}`);
  if (res.filter((r) => r.status === 200).length > 1) repro.push(`both demotions answered 200`);
  if (res.some((r) => r.status >= 500 || r.status === 0)) repro.push(`5xx: ${res.map((r) => show(r)).join(' ; ')}`);
  return { ok: !repro.length, numbers: { responses: tally(res), owners_left_1: owners === 1 ? 1 : 0 }, repro };
}, { rounds: Number(process.env.C11_ROUNDS || 20) });
