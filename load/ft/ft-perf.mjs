// FT-P1 and FT-P2: seeds through the API on port 8189, then runs
// load/ft/ft-p.k6.js in the grafana/k6 image (docker run --rm, script on stdin,
// ids and tokens in an environment variable, never on disk), and writes the
// numbers (no tokens) to load/ft/results/.
//
//   node load/ft/ft-perf.mjs P1     fee run, then plain run, back to back
//   node load/ft/ft-perf.mjs P2     owner run, then lead run
//
// Pass (fixed before the run):
//  FT-P1: create and pay p95 < 500 ms, only 2xx, and the fee run's p95 (create
//         and pay each) at most 1.25 x the plain run's on the same stack.
//  FT-P2: ledger p95 < 500 ms, only 2xx, and at most 1.25 x the recorded
//         P6 (owner) and P12 (lead) figures given in BASELINE_P6 / BASELINE_P12.
import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gate, lib, pool, feeEvent } from './ft-lib.mjs';

const { api, createOrg, order, pay, refund, registerUsers, show } = lib;
// Imported after ft-lib has pinned BASE_URL to port 8189.
const { addOrgUsers, createTeam, mustAddTeamMember, setEventTeam } = await import('../teams-lib.mjs');
if (lib.BASE_URL !== 'http://localhost:8189') throw new Error(`unexpected base ${lib.BASE_URL}`);
const WHICH = process.argv[2];
const RESULTS = fileURLToPath(new URL('./results/', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./ft-p.k6.js', import.meta.url));
mkdirSync(RESULTS, { recursive: true });
const BASELINE = { P6: Number(process.env.BASELINE_P6 || 24), P12: process.env.BASELINE_P12 ? Number(process.env.BASELINE_P12) : null };

function k6(env, seed) {
  return new Promise((resolve, reject) => {
    const args = ['run', '--rm', '-i', '--add-host=host.docker.internal:host-gateway', '-e', 'SEED_JSON', '-e', 'BASE_URL=http://host.docker.internal:8189'];
    for (const [k, v] of Object.entries(env)) args.push('-e', `${k}=${v}`);
    args.push('grafana/k6', 'run', '--quiet', '-');
    const child = spawn('docker', args, { env: { ...process.env, SEED_JSON: JSON.stringify(seed) }, stdio: ['pipe', 'pipe', 'pipe'] });
    createReadStream(SCRIPT).pipe(child.stdin);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('close', (codeNum) => {
      const line = out.split('\n').find((l) => l.startsWith('FTRESULT '));
      if (!line) return reject(new Error(`k6 gave no result (exit ${codeNum}): ${out.slice(-2000)}`));
      resolve({ exit: codeNum, ...JSON.parse(line.slice(9)) });
    });
  });
}

const stat = (v) => (v ? { p50: Math.round(v.med), p95: Math.round(v['p(95)']), p99: Math.round(v['p(99)']), max: Math.round(v.max), count: v.count } : null);

async function seedP1() {
  const [owner] = await registerUsers(1);
  const buyers = await registerUsers(50, 16);
  const org = await createOrg(owner.token);
  const tt = (fee) => [
    { name: 'General Admission', price_cents: 2500, fee_cents: fee[0], quantity: 1000000, max_per_order: 10 },
    { name: 'Front Row', price_cents: 6000, fee_cents: fee[1], quantity: 1000000, max_per_order: 10 },
  ];
  const fee = [];
  const plain = [];
  for (const [rate, f] of [[500, [1, 250]], [1300, [250, 0]], [2500, [100000000, 99]]]) fee.push(await feeEvent(owner, org.id, rate, tt(f)));
  for (let i = 0; i < 3; i++) plain.push(await feeEvent(owner, org.id, undefined, tt([0, 0])));
  const ids = (l) => l.map((e) => ({ id: e.event.id, tts: e.ticketTypes.map((t) => t.id) }));
  return { org: org.id, seed: { fee_events: ids(fee), plain_events: ids(plain), buyers: buyers.map((b) => b.token) } };
}

async function seedP2() {
  const [owner] = await registerUsers(1);
  const buyers = await registerUsers(50, 16);
  const org = await createOrg(owner.token);
  const team = await createTeam(owner.token, org.id, 'Toronto Programming');
  const [lead] = await addOrgUsers(owner.token, org.id, 1, 'staff');
  await mustAddTeamMember(owner.token, org.id, team.id, lead.id, 'lead');
  // PLAIN=1: the same org shape with no fee and no tax, as a same-stack control.
  const PLAIN = process.env.PLAIN === '1';
  const rates = PLAIN ? [0, 0, 0, 0] : [500, 1300, 2500, 0];
  const fees = [1, 250, 99, 0];
  const events = [];
  for (let i = 0; i < 20; i++) {
    const e = await feeEvent(owner, org.id, rates[i % 4], [{ name: 'General Admission', price_cents: 2500 + i * 10, fee_cents: PLAIN ? 0 : fees[(i + 1) % 4] || 175, quantity: 100000, max_per_order: 10 }]);
    if (i % 2 === 0) {
      const r = await setEventTeam(owner.token, org.id, e.event.id, team.id);
      if (r.status !== 200) throw new Error(show(r));
    }
    events.push(e);
  }
  const PAYMENTS = 4800;
  const REFUNDS = 200;
  const paid = await pool(Array.from({ length: PAYMENTS }, (_, i) => i), 30, async (i) => {
    const e = events[i % events.length];
    const b = buyers[i % buyers.length];
    const o = await order(b.token, e.event.id, [{ ticket_type_id: e.ticketTypes[0].id, quantity: 1 + (i % 2) }]);
    if (o.status !== 201) throw new Error(show(o));
    const p = await pay(b.token, o.body.order.id);
    if (p.status !== 200) throw new Error(show(p));
    return { orderId: o.body.order.id, ticket: p.body.tickets[0].id };
  });
  await pool(paid.slice(0, REFUNDS), 20, async (x) => {
    const r = await refund(owner.token, org.id, x.orderId, [x.ticket]);
    if (r.status !== 201) throw new Error(show(r));
  });
  const all = await api('GET', `/api/orgs/${org.id}/ledger?limit=1`, { token: owner.token });
  const mine = await api('GET', `/api/orgs/${org.id}/ledger?limit=1`, { token: lead.token });
  return { summary: all.body.summary, lead_summary: mine.body.summary, seed: { ledger_org: org.id, owner: owner.token, lead: lead.token } };
}

await gate();
const t0 = Date.now();
if (WHICH === 'P1') {
  const s = await seedP1();
  console.log(`seeded P1 in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await gate();
  const fee = await k6({ SCENARIO: 'P1', MODE: 'fee' }, s.seed);
  console.log('fee run', JSON.stringify(fee));
  await gate();
  const plain = await k6({ SCENARIO: 'P1', MODE: 'plain' }, s.seed);
  console.log('plain run', JSON.stringify(plain));
  const r = {
    fee: { create: stat(fee.create), pay: stat(fee.pay), statuses: fee.statuses, non_2xx_rate: fee.non_2xx?.rate, thresholds_failed: fee.thresholds_failed, exit: fee.exit },
    plain: { create: stat(plain.create), pay: stat(plain.pay), statuses: plain.statuses, non_2xx_rate: plain.non_2xx?.rate, thresholds_failed: plain.thresholds_failed, exit: plain.exit },
  };
  r.ratio = { create: r.fee.create.p95 / r.plain.create.p95, pay: r.fee.pay.p95 / r.plain.pay.p95 };
  r.pass = !r.fee.thresholds_failed.length && !r.plain.thresholds_failed.length && r.ratio.create <= 1.25 && r.ratio.pay <= 1.25;
  writeFileSync(`${RESULTS}ft-p1.json`, JSON.stringify(r, null, 2));
  console.log(JSON.stringify(r));
} else if (WHICH === 'P2') {
  const s = await seedP2();
  console.log(`seeded P2 in ${((Date.now() - t0) / 1000).toFixed(0)} s; owner summary ${JSON.stringify(s.summary)}; lead summary ${JSON.stringify(s.lead_summary)}`);
  await gate();
  const owner = await k6({ SCENARIO: 'P2', ROLE: 'owner' }, s.seed);
  console.log('owner run', JSON.stringify(owner));
  await gate();
  const lead = await k6({ SCENARIO: 'P2', ROLE: 'lead' }, s.seed);
  console.log('lead run', JSON.stringify(lead));
  const r = {
    seed_summary: s.summary, lead_summary: s.lead_summary,
    owner: { ledger: stat(owner.ledger), statuses: owner.statuses, thresholds_failed: owner.thresholds_failed, exit: owner.exit },
    lead: { ledger: stat(lead.ledger), statuses: lead.statuses, thresholds_failed: lead.thresholds_failed, exit: lead.exit },
    baseline: BASELINE,
  };
  r.ratio = { owner_vs_P6: r.owner.ledger.p95 / BASELINE.P6, lead_vs_P12: BASELINE.P12 ? r.lead.ledger.p95 / BASELINE.P12 : null };
  writeFileSync(`${RESULTS}ft-p2${process.env.PLAIN === '1' ? '-plain' : ''}.json`, JSON.stringify(r, null, 2));
  console.log(JSON.stringify(r));
} else {
  console.error('usage: node load/ft/ft-perf.mjs P1|P2');
  process.exit(2);
}
