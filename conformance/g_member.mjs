import { api, reg, mkOrg, addMember, uniq, expect, summary } from './lib.mjs';
const owner = await reg(); const org = await mkOrg(owner.token); const st = await reg(); await addMember(owner.token, org.id, st.email, 'staff');
const ghost = `${uniq('ghost')}@example.com`;
for (let i = 0; i < 2; i++) {
  const a = await api('POST', `/api/orgs/${org.id}/members`, { token: owner.token, body: { email: ghost, role: 'boss' } }); console.log('owner, unknown email, bad role:', a.status, a.code);
  const b = await api('POST', `/api/orgs/${org.id}/members`, { token: st.token, body: { email: ghost, role: 'staff' } }); console.log('staff, unknown email:', b.status, b.code);
  const c = await api('POST', `/api/orgs/${org.id}/members`, { token: owner.token, body: { email: 'not-an-email', role: 'boss' } }); console.log('owner, malformed email:', c.status, c.code);
  const d = await api('POST', `/api/orgs/${org.id}/members`, { token: owner.token, body: { email: ghost, role: 'staff', extra: 1 } }); console.log('owner, unknown email, extra field:', d.status, d.code);
}
