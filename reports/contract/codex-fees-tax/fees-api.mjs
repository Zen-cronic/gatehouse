import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { existsSync } from 'node:fs';

export const base = 'http://localhost:8189/api';
export const fresh = () => randomUUID();
export const tax = (price, fee, rate) =>
  Number((BigInt(price + fee) * BigInt(rate) + 5000n) / 10000n);
export const line = (type, quantity = 1) => ({ticket_type_id: type.id, quantity});
export const unit = (price, fee, rate) =>
  ({price_paid_cents: price, fee_cents: fee, tax_cents: tax(price, fee, rate)});
export const pick = (o, fields) => Object.fromEntries(fields.map(k => [k, o?.[k] ?? '<missing>']));
export const ticketFields = ['price_paid_cents', 'fee_cents', 'tax_cents'];
export const orderFields = ['subtotal_cents', 'discount_cents', 'fees_cents', 'tax_cents', 'total_cents'];
export function totals(units) {
  const sum = k => units.reduce((n, u) => n + u[k], 0);
  const p = sum('price_paid_cents'), f = sum('fee_cents'), t = sum('tax_cents');
  return {subtotal_cents:p, discount_cents:0, fees_cents:f, tax_cents:t, total_cents:p+f+t};
}
export const requestStats = {requests:0, inFlight:0, peak:0, checks:0, registered:0, orgs:0, placed:0, payments:0};
export const findings = new Map();
export const observations = new Map();
export function observe(label, value) {
  const values = observations.get(label) ?? {};
  values[value] = (values[value] ?? 0) + 1;
  observations.set(label,values);
}
let limit;
const placed = new Set();

export function begin() {
  if (existsSync(new URL('./WAIT', import.meta.url))) throw Error('Start gate is closed');
  limit = AbortSignal.timeout(110_000);
}
export function same(label, actual, expected, context = {}) {
  requestStats.checks++;
  if (isDeepStrictEqual(actual, expected)) return;
  const failure = findings.get(label) ?? {label, count:0, examples:[]};
  failure.count++;
  if (failure.examples.length < 3) failure.examples.push({context, actual, expected});
  findings.set(label, failure);
}
export async function http(method, path, token, body, key) {
  if (!limit || !path.startsWith('/') || path.startsWith('//')) throw Error('Invalid request');
  limit.throwIfAborted();
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (key) headers['Idempotency-Key'] = key;
  if (body !== undefined && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  requestStats.inFlight++;
  requestStats.peak = Math.max(requestStats.inFlight, requestStats.peak);
  try {
    if (requestStats.inFlight > 40) throw Error('Concurrency cap exceeded');
    requestStats.requests++;
    const res = await fetch(base + path, {method, body, headers, redirect:'error', signal:limit});
    const raw = await res.text();
    let data;
    try { data = JSON.parse(raw); } catch { data = {text:raw.slice(0, 200)}; }
    if (res.status === 201 && path === '/auth/register') requestStats.registered++;
    if (res.status === 201 && path === '/orgs') requestStats.orgs++;
    if (res.status === 201 && path.endsWith('/orders') && data.order) {
      placed.add(data.order.id);
      requestStats.placed = placed.size;
    }
    if (res.status === 200 && method === 'POST' && path.endsWith('/pay')) requestStats.payments++;
    return {method, path, status:res.status, data};
  } catch (e) {
    if (e.cause) throw Error('Transport: ' + (e.cause.code ?? e.cause.message), {cause:e});
    throw e;
  } finally { requestStats.inFlight--; }
}
export async function expectResponse(status, ...args) {
  const r = await http(...args);
  if (r.status !== status) throw Error(JSON.stringify({
    method:r.method, path:r.path, status:r.status, error:r.data.error ?? r.data.text,
    expectedStatus:status
  }));
  return r.data;
}
export const get = (path, token) => expectResponse(200, 'GET', path, token);
export const post = (status, path, token, body, key) => expectResponse(status, 'POST', path, token, body, key);
export const patch = (path, token, body) => expectResponse(200, 'PATCH', path, token, body);
export async function pages(path, token, size=100) {
  const items = [], summaries = [], seen = new Set();
  let count = 0;
  let cursor = null;
  do {
    const params = new URLSearchParams({limit:String(size)});
    if (cursor) params.set('cursor', cursor);
    const page = await get(path + (path.includes('?') ? '&' : '?') + params, token);
    count++;
    items.push(...page.items);
    if (Object.hasOwn(page, 'summary')) summaries.push(page.summary);
    cursor = page.next_cursor;
    if (cursor && seen.has(cursor)) throw Error('Repeated cursor at ' + path);
    seen.add(cursor);
  } while (cursor);
  return {items, summaries, count};
}
export async function register() {
  const email = 'fees-' + fresh() + '@example.test';
  const u = await post(201, '/auth/register', null, {email, name:'Fee test buyer', password:fresh()});
  return {email, token:u.token, id:u.user.id};
}
export async function fixture() {
  const [owner, buyer] = await Promise.all([register(), register()]);
  const slug = 'fee-' + fresh();
  const {org} = await post(201, '/orgs', owner.token, {name:'Fee contract', slug});
  return {owner:owner.token, buyer:buyer.token, buyerEmail:buyer.email, slug, org:'/orgs/'+org.id};
}
export function eventBody(rate) {
  const day = new Date(Date.now()+90*86400_000).toISOString().slice(0,10);
  return {title:'Fee contract', description:'Local test fixture', timezone:'UTC',
    starts_at_local:day+'T10:00', ends_at_local:day+'T12:00', tax_rate_bps:rate};
}
export const typeBody = (price, fee, quantity=2000) =>
  ({name:'General-'+fresh().slice(0,8), price_cents:price, fee_cents:fee, quantity, max_per_order:Math.min(quantity,1000)});
export async function event(c, rate) {
  const {event:e} = await post(201, c.org+'/events', c.owner, eventBody(rate));
  return {...e, path:c.org+'/events/'+e.id, public:'/events/'+e.id};
}
export async function type(c, e, price, fee, quantity) {
  const {ticket_type:t} = await post(201, e.path+'/ticket-types', c.owner, typeBody(price,fee,quantity));
  return {...t, path:e.path+'/ticket-types/'+t.id};
}
export const publish = (c,e) => post(200, e.path+'/publish', c.owner);
export const create = (c,e,items,buyer=c.buyer,key=fresh()) =>
  post(201, e.public+'/orders', buyer, {items}, key);
export const detail = (c,id) => get('/orders/'+id, c.owner);
export const pay = (buyer,id) => post(200, '/orders/'+id+'/pay', buyer, {card_number:'4242424242424242'});
export const refundPath = (c,id) => c.org+'/orders/'+id+'/refunds';
export const refund = (c,id,tickets) => post(201, refundPath(c,id), c.owner, {ticket_ids:tickets}, fresh());
export const cancelEvent = (c,e) => post(200, e.path+'/cancel', c.owner);
export function checkOrder(label, data, units, phase, ctx={}) {
  const where = {order:data.order.id, phase, ...ctx};
  same(label+' order amounts', pick(data.order,orderFields), totals(units), where);
}
export function checkTickets(label, data, expected, phase) {
  const key = u => JSON.stringify(ticketFields.map(f => u[f]));
  const counts = values => Object.fromEntries([...Map.groupBy(values,key)]
    .map(([k,v]) => [k,v.length]));
  const types = Map.groupBy(data.tickets, t => t.ticket_type_id);
  same(label+' ticket types', [...types.keys()].sort(), [...expected.keys()].sort(), {order:data.order.id,phase});
  for (const [id,units] of expected) {
    same(label+' ticket amounts and counts', counts(types.get(id) ?? []), counts(units),
      {order:data.order.id, type:id, phase});
  }
}
export async function buy(c,e,parts,label, buyer=c.buyer) {
  const items = parts.map(([t,q]) => line(t,q));
  const expected = new Map();
  for (const [t,q,u] of parts) expected.set(t.id,[...(expected.get(t.id)??[]), ...Array(q).fill(u)]);
  const units = [...expected.values()].flat();
  const placed = await create(c,e,items,buyer);
  checkOrder(label,placed,units,'create');
  const status = totals(units).total_cents === 0 ? 'paid' : 'pending';
  same(label+' create status',placed.order.status,status,{order:placed.order.id});
  if (placed.order.status === 'paid') checkTickets(label,placed,expected,'create');
  const paid = placed.order.status === 'pending' ? await pay(buyer,placed.order.id) : placed;
  same(label+' paid status',paid.order.status,'paid',{order:paid.order.id});
  checkOrder(label,paid,units,'paid');
  checkTickets(label,paid,expected,'paid');
  const read = await detail(c,paid.order.id);
  checkOrder(label,read,units,'read');
  checkTickets(label,read,expected,'read');
  return paid;
}

// Audit the entire fresh org. The map records which operation actually voided
// each ticket. A manual refund retains the fee even when cancellation follows.
export async function ledger(c, modes=new Map(), stage='ledger', pageSize=100, expectedPaidIds) {
  const listed = (await pages(c.org+'/orders',c.owner)).items;
  const {items:entries,summaries,count} = await pages(c.org+'/ledger',c.owner,pageSize);
  const byOrder = Map.groupBy(entries, x => x.order_id);
  const summary = {gross_cents:0, refunded_cents:0, net_cents:0, fees_cents:0, tax_cents:0};
  const knownPaid = new Set(), voidIds = [], refundTotals = new Map();
  for (const item of listed) {
    const {order,tickets} = await detail(c,item.id);
    const paid = ['paid','refunded','partially_refunded'].includes(order.status);
    const payments = (byOrder.get(order.id)??[]).filter(x => x.type === 'payment');
    same('payment entries',payments.map(x=>x.amount_cents),paid && order.total_cents>0 ? [order.total_cents] : [],{stage, order:order.id});
    if (!paid) continue;
    knownPaid.add(order.id);
    summary.gross_cents += order.total_cents;
    let refunded = 0;
    for (const t of tickets) {
      const mode = modes.get(t.id);
      if (t.status === 'void') {
        voidIds.push(t.id);
        const amount = t.price_paid_cents+t.tax_cents+(mode === 'cancel'?t.fee_cents:0);
        same('void ticket refunded_cents', t.refunded_cents, amount,{stage, ticket:t.id, mode});
        refunded += t.refunded_cents;
      }
      if (t.status !== 'void' || mode === 'manual') summary.fees_cents += t.fee_cents;
      if (t.status !== 'void') summary.tax_cents += t.tax_cents;
    }
    refundTotals.set(order.id,refunded);
    summary.refunded_cents += refunded;
  }
  if (expectedPaidIds) same('paid order identities',[...knownPaid].sort(),[...expectedPaidIds].sort(),{stage});
  same('void ticket identities',voidIds.sort(),[...modes.keys()].sort(),{stage});
  same('ledger has no unrelated entries',entries.filter(x=>!knownPaid.has(x.order_id)).length,0,{stage});
  for (const [id,refunded] of refundTotals) {
    const actual = (byOrder.get(id)??[]).filter(x=>x.type==='refund').reduce((n,x)=>n+x.amount_cents,0);
    same('refund ledger vs void tickets',actual,refunded,{stage,order:id});
  }
  summary.net_cents = summary.gross_cents-summary.refunded_cents;
  same('ledger supplies summary on every page',summaries.length,count,{stage});
  const sumEntries = type => entries.filter(x=>x.type === type).reduce((n,x)=>n+x.amount_cents,0);
  const gross = sumEntries('payment'), refunded = sumEntries('refund');
  for (const s of summaries) {
    for (const [k,v] of Object.entries(summary)) same('ledger summary '+k,s[k],v,{stage,observed:s});
    same('summary matches entries',pick(s,['gross_cents','refunded_cents','net_cents']),
      {gross_cents:gross,refunded_cents:refunded,net_cents:gross-refunded},{stage});
  }
  return entries;
}
