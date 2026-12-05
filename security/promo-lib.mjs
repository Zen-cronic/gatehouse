// Shared bits for the promo code security scripts (security/promo-*.mjs).
// Black-box: everything goes through HTTP against SPEC.md, Addendum B section 1.
import './promo-env.mjs';
export * from '../tests/helpers/api.mjs';
export * from '../tests/helpers/fixtures.mjs';
export * from '../tests/helpers/pricing.mjs';
export { createTeam, mustAddTeamMember, addOrgUser, createTeamEvent } from '../tests/helpers/teams.mjs';
import { brief } from '../tests/helpers/api.mjs';

const results = [];
let scenario = '';

export function section(name) {
  scenario = name;
  console.log(`\n== ${name}`);
}

// Records one check. `ok` true is PASS, false FAIL, null NOT OBSERVABLE.
export function check(label, ok, detail = '') {
  const tag = ok === null ? 'NOT OBSERVABLE' : ok ? 'PASS' : 'FAIL';
  results.push({ scenario, label, tag });
  console.log(`${tag}  ${label}${detail ? `  [${detail}]` : ''}`);
  return ok;
}

// A check on status and error code. Returns true when both match.
export function checkErr(label, res, status, code) {
  const ok = res.status === status && (code === undefined || res.body?.error?.code === code);
  return check(label, ok, `expected ${status}${code ? ` ${code}` : ''}, got ${brief(res)}`);
}

export function summary() {
  const by = {};
  for (const r of results) {
    by[r.scenario] ??= { PASS: 0, FAIL: 0, 'NOT OBSERVABLE': 0 };
    by[r.scenario][r.tag] += 1;
  }
  console.log('\n== Summary');
  for (const [s, c] of Object.entries(by)) console.log(`${s}: PASS ${c.PASS}, FAIL ${c.FAIL}, NOT OBSERVABLE ${c['NOT OBSERVABLE']}`);
  const fails = results.filter((r) => r.tag === 'FAIL').length;
  console.log(`TOTAL: ${results.length} checks, ${fails} FAIL`);
  process.exitCode = fails ? 1 : 0;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
