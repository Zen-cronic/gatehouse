// Builds the markdown report from a run.sh results folder.
//   node load/report.mjs <results dir> <report path> <commit> "<ids>"

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const [dir, reportPath, commit, idList] = process.argv.slice(2);
const ids = idList.split(/\s+/).filter(Boolean);
const read = (name) => (existsSync(`${dir}/${name}`) ? readFileSync(`${dir}/${name}`, 'utf8').trim() : '');

const TARGET = {
  P1: ['http_req_duration{scenario:main}'], P2: ['http_req_duration{scenario:main}'], P3: ['http_req_duration{scenario:main}'],
  P4: ['http_req_duration{scenario:main}'], P5: ['http_req_duration{scenario:main}'], P6: ['http_req_duration{scenario:main}'],
  P7: ['http_req_duration{scenario:main}'], P10: ['http_req_duration{scenario:reads}', 'http_req_duration{scenario:logins}'],
  P9: ['http_req_duration{phase:stress}', 'http_req_duration{phase:settled}'],
};

const ms = (v) => (typeof v === 'number' ? Math.round(v) : '-');

function perf(id) {
  const exit = Number(read(`${id}.exit`));
  const log = read(`${id}.log`);
  const skip = log.match(/SKIP [^"\n]*/);
  if (skip) return { id, status: 'skipped', line: skip[0].replace(/^SKIP /, ''), details: [] };
  const raw = read(`${id}.json`);
  if (!raw) return { id, status: 'fail', line: `k6 exited ${exit} with no summary`, details: ['```', log.slice(-1500), '```'] };
  const m = JSON.parse(raw).metrics;
  const keys = TARGET[id] || Object.keys(m).filter((k) => k.startsWith('http_req_duration{name:'));
  const rows = keys.filter((k) => m[k]).map((k) => `${k.replace(/^http_req_duration/, '')}: p50 ${ms(m[k].med)}, p95 ${ms(m[k]['p(95)'])}, p99 ${ms(m[k]['p(99)'])}, max ${ms(m[k].max)} ms`);
  const reqs = m.http_reqs?.count ?? 0;
  const fivexx = m.server_errors?.count ?? 0;
  const failed = m.http_req_failed ? Math.round((m.http_req_failed.value ?? m.http_req_failed.rate ?? 0) * reqs) : 0;
  const restart = read(`${id}.restart`);
  const status = exit === 0 && !restart ? 'pass' : 'fail';
  const head = keys.map((k) => m[k]).find(Boolean);
  return {
    id,
    status,
    line: `p50 ${ms(head?.med)} / p95 ${ms(head?.['p(95)'])} / p99 ${ms(head?.['p(99)'])} ms; ${reqs} requests, ${fivexx} 5xx, ${failed} non-2xx${restart ? '; API RESTARTED' : ''}`,
    details: [...rows.map((r) => `- ${r}`), `- k6 exit code ${exit} (99 means a threshold failed)`, ...(restart ? [`- ${restart}`] : []), `- docker stats at 40 s: ${read(`${id}.stats`) || 'not captured'}`],
  };
}

function correctness(id) {
  const log = read(`${id}.log`);
  const line = log.split('\n').filter((l) => l.startsWith('RESULT ')).pop();
  if (!line) return { id, status: 'fail', line: 'no RESULT line (crashed)', details: ['```', log.slice(-2000), '```'] };
  const r = JSON.parse(line.slice(7));
  if (r.status === 'skip') return { id, status: 'skipped', line: r.note, details: [] };
  const lat = r.numbers?.latency_ms;
  const { latency_ms, ...rest } = r.numbers || {};
  const details = [`- numbers: \`${JSON.stringify(rest)}\``, `- docker stats after: ${read(`${id}.stats`) || 'not captured'}`];
  if (r.note) details.push(`- note: ${r.note}`);
  if (r.repro?.length) details.push('- smallest reproduction (first bad round):', '```', ...r.repro, '```');
  return {
    id,
    status: r.status,
    line: `${r.rounds} rounds, ${r.bad_rounds} bad; ${lat?.requests ?? 0} requests, p50 ${lat?.p50 ?? '-'} / p95 ${lat?.p95 ?? '-'} / p99 ${lat?.p99 ?? '-'} ms${r.note ? ` (${r.note})` : ''}`,
    details,
  };
}

const results = ids.map((id) => (id.startsWith('P') ? perf(id) : correctness(id)));
const out = [];
out.push(`# Load run ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC, commit ${commit}`);
out.push('');
out.push(`Stack: probe copy of the app at \`${commit}\`, ${process.env.BASE_URL || 'http://localhost:8186'}, settings: ${process.env.STACK_MODE || 'defaults'}. k6 runs in the grafana/k6 image through host.docker.internal; the C scripts run on the host with Node ${process.version}.`);
out.push('Data: the seeded org (100 published events, 10,000 tickets, 5,000 ledger entries) plus 20 small orgs, and whatever earlier scenarios added.');
if (process.env.NOTE) out.push(`Note: ${process.env.NOTE}`);
const seedLog = read('seed.log');
if (seedLog) out.push('', 'Seed: ' + (seedLog.split('\n').find((l) => l.startsWith('made:')) || 'see log'));
out.push('', '| Scenario | Result | Numbers |', '|---|---|---|');
for (const r of results) out.push(`| ${r.id} | ${r.status} | ${String(r.line).replace(/\|/g, '/')} |`);
out.push('', '## Details', '');
for (const r of results) {
  out.push(`### ${r.id}: ${r.status}`, '', ...(r.details.length ? r.details : [`- ${r.line}`]), '');
}
mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, out.join('\n'));
const failed = results.filter((r) => r.status === 'fail').map((r) => r.id);
console.log(`pass ${results.filter((r) => r.status === 'pass').length}, fail ${failed.length} ${failed.join(' ')}, skipped ${results.filter((r) => r.status === 'skipped').length}`);
