import * as cases from './fees-cases.mjs';
import {begin, findings, fixture, get, observations, requestStats, same} from './fees-api.mjs';
import {existsSync} from 'node:fs';

// Even the combined run has a single wall-clock limit. Each scenario owns its org.
const scenario = process.argv[2];
if (!(Object.hasOwn(cases,scenario) || scenario === 'health' || scenario === 'all')) {
  console.error('Choose one of: health, all, '+Object.keys(cases).join(', '));
  process.exit(64);
}
if (process.argv[3] !== undefined && (scenario !== 'amounts' || !/^(?:[1-9]|[12][0-9]|3[0-5])$/.test(process.argv[3]) || process.argv.length !== 4)) {
  console.error('Only amounts accepts an extra argument: a matrix case number from 1 to 35.');
  process.exit(64);
}
if (existsSync(new URL('./WAIT',import.meta.url))) {
  console.error('Start gate closed. No request sent.');
  process.exit(75);
}
const started = performance.now();
const deadline = setTimeout(()=>{console.error('Scenario exceeded 115 seconds'); process.exit(2);},115000);
begin();
const selected = scenario==='all' ? ['health','contract','amounts','snapshots','waitlist','refunds',
  'differentTickets','cancelRace','idempotency','buyers','csv'] : [scenario];
let exit = 0;
for (const name of selected) {
  const before = {...requestStats}, start = performance.now();
  requestStats.peak = 0;
  findings.clear();
  observations.clear();
  let error;
  try {
    if (name==='health') same('health',await get('/health'),{status:'ok'});
    else await cases[name](await fixture());
  } catch (e) {
    error = e.message;
    const errors = e.cause?.cause?.errors ?? [];
    if (errors.length) error += ' ('+errors.map(x=>x.code).join(', ')+')';
  }
  const counters = Object.fromEntries(Object.entries(requestStats).map(([k,v])=>
    [k,k==='peak'||k==='inFlight'?v:v-before[k]]));
  console.log(JSON.stringify({scenario:name,seconds:+((performance.now()-start)/1000).toFixed(3),
    ...counters,findings:[...findings.values()],observations:Object.fromEntries(observations),error}));
  exit = Math.max(exit,error?2:findings.size?1:0);
  if (error && (name==='health' || error.startsWith('Transport:') || performance.now()-started>108000)) break;
}
clearTimeout(deadline);
process.exitCode = exit;
