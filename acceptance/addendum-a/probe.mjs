// Addendum A: smoke probe of the team routes before the full run.
// Prints statuses; no pass or fail.
import { api, RUN } from './lib.mjs';
console.log((await api('GET','/health')).text);
const u = await api('POST','/auth/register',{body:{email:`j2probe-${RUN}@example.com`,password:'Tester-pass-12345',name:'Probe'}});
console.log(u.status);
const t = u.json.token;
const o = await api('POST','/orgs',{token:t,body:{name:'Probe',slug:`j2p-${RUN}`}});
console.log(o.status,o.text);
const oid=o.json.org.id;
const tm = await api('POST',`/orgs/${oid}/teams`,{token:t,body:{name:'Root'}});
console.log(tm.status,tm.text);
const ev = await api('POST',`/orgs/${oid}/events`,{token:t,body:{title:'E',description:'d',timezone:'America/Toronto',starts_at_local:'2027-06-01T10:00',ends_at_local:'2027-06-01T12:00',team_id:tm.json.team.id}});
console.log(ev.status,ev.text);
const tt = await api('POST',`/orgs/${oid}/events/${ev.json.event.id}/ticket-types`,{token:t,body:{name:'GA',price_cents:1000,quantity:50}});
console.log(tt.status,tt.text);
const pub = await api('POST',`/orgs/${oid}/events/${ev.json.event.id}/publish`,{token:t});
console.log(pub.status,pub.text);
const ord = await api('POST',`/events/${ev.json.event.id}/orders`,{token:t,headers:{'Idempotency-Key':'k1'},body:{items:[{ticket_type_id:tt.json.ticket_type.id,quantity:2}]}});
console.log(ord.status,ord.text);
const pay = await api('POST',`/orders/${ord.json.order.id}/pay`,{token:t,body:{card_number:'4242424242424242'}});
console.log(pay.status,pay.text);
const led = await api('GET',`/orgs/${oid}/ledger`,{token:t});
console.log(led.status,led.text);
const lt = await api('GET',`/orgs/${oid}/teams`,{token:t}); console.log(lt.status, lt.text);
const tmm = await api('POST',`/orgs/${oid}/teams/${tm.json.team.id}/members`,{token:t,body:{user_id:u.json.user.id,role:'lead'}}); console.log(tmm.status,tmm.text);
const tml = await api('GET',`/orgs/${oid}/teams/${tm.json.team.id}/members`,{token:t}); console.log(tml.status,tml.text);
const ol = await api('GET',`/orgs/${oid}/orders`,{token:t}); console.log(ol.status,ol.text.slice(0,600));
