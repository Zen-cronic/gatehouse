import {
  same, pick, unit, line, orderFields, ticketFields, totals, fresh, observe,
  pages, post, get, patch, http, eventBody, typeBody, register, event, type,
  publish, create, detail, pay, refund, refundPath, cancelEvent, buy, ledger, checkOrder, checkTickets,
} from './fees-api.mjs';

export async function contract(c) {
  const e = await event(c), t = await type(c,e,100);
  same('event default',e.tax_rate_bps,0);
  same('type default',t.fee_cents,0);
  await publish(c,e);
  async function publicFields(rate,fee,phase) {
    const visible = await get(e.public);
    const events = (await pages('/events?org='+c.slug)).items;
    same('public event list',events.find(x=>x.id===e.id)?.tax_rate_bps,rate,{phase});
    same('public event detail',visible.event.tax_rate_bps,rate,{phase});
    same('public ticket type',visible.ticket_types.find(x=>x.id===t.id)?.fee_cents,fee,{phase});
  }
  await publicFields(0,0,'default');
  for (const [rate,fee] of [[2500,100000000],[0,0],[1300,27]]) {
    const e2 = await event(c,rate), t2 = await type(c,e2,100,fee);
    same('event create field',e2.tax_rate_bps,rate);
    same('type create field',t2.fee_cents,fee);
    const a = await patch(e.path,c.owner,{tax_rate_bps:rate});
    const b = await patch(t.path,c.owner,{fee_cents:fee});
    same('event patch field',a.event.tax_rate_bps,rate);
    same('type patch field',b.ticket_type.fee_cents,fee);
    await publicFields(rate,fee,'PATCH');
  }
  for (const [field,max,createPath,patchPath,bodyFor,stored] of [
    ['tax_rate_bps',2500,c.org+'/events',e.path,eventBody,1300],
    ['fee_cents',100000000,e.path+'/ticket-types',t.path,f=>typeBody(100,f),27]
  ]) {
    for (const value of [-1,max+1,0.5,'12']) {
      for (const method of ['POST','PATCH']) {
        const body = method==='POST' ? bodyFor(value) : {[field]:value};
        const r = await http(method,method==='POST'?createPath:patchPath,c.owner,body);
        same('invalid '+field+' on '+method,
          {status:r.status,code:r.data.error?.code}, {status:400,code:'validation_error'},
          {value, response:r.data});
        if (method==='PATCH') {
          const visible = await get(e.public);
          const observed = field==='tax_rate_bps' ? visible.event : visible.ticket_types.find(x=>x.id===t.id);
          same('invalid PATCH preserves '+field,observed[field],stored,{value});
          if (observed[field]!==stored) await patch(patchPath,c.owner,{[field]:stored});
        }
      }
    }
  }
}

export async function amounts(c) {
  const e = await event(c,0);
  const a = await type(c,e,0,0), b = await type(c,e,0,0);
  await publish(c,e);
  const matrix = [
    [0,0,0,2],[0,0,2500,3],[0,1,0,1],[0,2,2500,4],
    [1,0,2500,3],[2,0,2500,3],[3,0,2500,4],
    [4999,0,1,3],[4000,1000,1,3],[1,5000,1,7],
    [0,15,1000,2],[1,149,100,2],[9,91,1300,4],[99,8,825,3],
    [100000000,100000000,2500,1000],[99999999,99999998,2499,23],
    [199,0,0,8],[0,100000000,1,9],[1,1,2499,5],
  ];
  let seed = 76109;
  function next(bound) {seed = (Math.imul(1664525,seed)+1013904223)>>>0; return seed%bound;}
  for (let i=0;i<16;i++) matrix.push([next(100000001),next(100000001),next(2501),1+next(11)]);
  const ids = [];
  for (const [index,values] of matrix.entries()) {
    if (process.argv[2]==='amounts' && process.argv[3] && Number(process.argv[3])!==index+1) continue;
    const [p,f,r,q] = values;
    await patch(e.path,c.owner,{tax_rate_bps:r});
    await patch(a.path,c.owner,{price_cents:p,fee_cents:f});
    const label = 'matrix '+(index+1)+' [price, fee, rate, quantity] '+JSON.stringify(values);
    try {
      const d = await buy(c,e,[[a,q,unit(p,f,r)]],label);
      ids.push(d.order.id);
    } catch (err) {
      if (!err.message.startsWith('{"method":')) throw err;
      same(label+' HTTP response',JSON.parse(err.message),'successful placement, payment and read');
    }
  }
  if (process.argv[2]==='amounts' && process.argv[3]) {
    await ledger(c,new Map(),'single amount case',13,ids);
    return;
  }
  await patch(e.path,c.owner,{tax_rate_bps:2500});
  await patch(a.path,c.owner,{price_cents:1,fee_cents:1});
  await patch(b.path,c.owner,{price_cents:8,fee_cents:2});
  const A=unit(1,1,2500), B=unit(8,2,2500);
  const compact = await buy(c,e,[[a,4,A],[b,3,B]],'mixed');
  const split = await buy(c,e,[[a,1,A],[b,2,B],[a,3,A],[b,1,B]],'split');
  same('split equivalence',pick(split.order,orderFields),pick(compact.order,orderFields));
  await ledger(c,new Map(),'amount matrix',13,[...ids,compact.order.id,split.order.id]);
}

export async function snapshots(c) {
  const e = await event(c,1000), t = await type(c,e,100,20);
  await publish(c,e);
  let values = [100,20,1000];
  const pending = [], paid = [];
  async function addPair() {
    const u = unit(...values), units = [u,u];
    const placed = await create(c,e,[line(t,2)]);
    checkOrder('snapshot',placed,units,'new pending');
    pending.push([placed.order.id,units]);
    const paidOrder = await buy(c,e,[[t,2,u]],'new order after edit');
    paid.push([paidOrder.order.id,units]);
  }
  await addPair();
  for (const [path,change,after] of [
    [t.path,{price_cents:337},[337,20,1000]],
    [t.path,{fee_cents:81},[337,81,1000]],
    [e.path,{tax_rate_bps:2500},[337,81,2500]],
  ]) {
    await patch(path,c.owner,change);
    for (const [id,units] of [...pending,...paid]) {
      const d = await detail(c,id);
      checkOrder('snapshot',d,units,'after '+Object.keys(change)[0]);
      if (paid.some(([paidId])=>id===paidId)) checkTickets('snapshot',d,new Map([[t.id,units]]),'after edit');
    }
    values = after;
    await addPair();
  }
  for (const [id,units] of pending) {
    const d = await pay(c.buyer,id);
    checkOrder('snapshot',d,units,'pay old hold');
    checkTickets('snapshot',d,new Map([[t.id,units]]),'pay old hold');
    const read = await detail(c,id);
    checkOrder('snapshot',read,units,'read after paying old hold');
    checkTickets('snapshot',read,new Map([[t.id,units]]),'read after paying old hold');
  }
  await ledger(c,new Map(),'snapshots',4,[...pending,...paid].map(([id])=>id));
}

export async function waitlist(c) {
  const waiting = await register();
  const ids = [], modes = new Map();
  for (const [p,f,r] of [[111,9,1250],[0,17,2500],[0,0,2500]]) {
    const e = await event(c,500), t = await type(c,e,75,5,1);
    await publish(c,e);
    const holder = await buy(c,e,[[t,1,unit(75,5,500)]],'waitlist original');
    ids.push(holder.order.id);
    await post(201,e.public+'/ticket-types/'+t.id+'/waitlist',waiting.token);
    await patch(e.path,c.owner,{tax_rate_bps:r});
    await patch(t.path,c.owner,{price_cents:p,fee_cents:f});
    const original = holder.tickets[0].id;
    await refund(c,holder.order.id,[original]);
    modes.set(original,'manual');
    const u = unit(p,f,r), total = totals([u]).total_cents;
    const orders = (await pages('/me/orders',waiting.token)).items.filter(x=>x.event_id===e.id);
    same('one promoted order',orders.length,1,{event:e.id});
    if (!orders.length) continue;
    const d = await detail(c,orders[0].id);
    same('promotion payment state',d.order.status,total?'pending':'paid',{p,f,r,order:d.order.id});
    checkOrder('promotion',d,[u],'promoted',{p,f,r});
    const issued = d.order.status === 'pending' ? await pay(waiting.token,d.order.id) : d;
    checkOrder('promotion',issued,[u],'paid');
    checkTickets('promotion',issued,new Map([[t.id,[u]]]),'paid');
    ids.push(d.order.id);
  }
  await ledger(c,modes,'waitlist',3,ids);
}

function checkRefund(cause, result, tickets, after) {
  const ids = tickets.map(t=>t.id);
  const voided = after.tickets.filter(t=>ids.includes(t.id));
  const sum = tickets.reduce((n,t)=>n+t.price_paid_cents+t.tax_cents,0);
  same('refund amount',result.refund.amount_cents,sum,{cause,order:result.order.id});
  same('refund amount vs recorded tickets',result.refund.amount_cents,
    voided.reduce((n,t)=>n+t.refunded_cents,0),{cause,order:result.order.id});
}
export async function refunds(c) {
  const e = await event(c,2500);
  const a = await type(c,e,11,3), b = await type(c,e,0,2);
  await publish(c,e);
  const paid = await buy(c,e,[[a,2,unit(11,3,2500)],[b,3,unit(0,2,2500)]],'refund fixture');
  const second = await buy(c,e,[[a,2,unit(11,3,2500)]],'second order');
  const ids = [paid.order.id,second.order.id], modes = new Map();
  await ledger(c,modes,'paid',1,ids);
  const subset = [a,b].map(type=>paid.tickets.find(t=>t.ticket_type_id===type.id));
  await patch(e.path,c.owner,{tax_rate_bps:0});
  await patch(a.path,c.owner,{fee_cents:99,price_cents:99});
  const issued = await refund(c,paid.order.id,subset.map(t=>t.id));
  const after = await detail(c,paid.order.id);
  checkRefund('multi-ticket partial',issued,subset,after);
  same('partial refund status',after.order.status,'partially_refunded');
  for (const t of subset) modes.set(t.id,'manual');
  const entries = await ledger(c,modes,'partial manual',1,ids);
  same('one manual refund entry',entries.filter(x=>x.type==='refund').map(x=>x.amount_cents),[issued.refund.amount_cents]);
  await post(200,e.path+'/check-in',c.owner,{code:second.tickets[0].code});
  await cancelEvent(c,e);
  for (const t of [...paid.tickets,...second.tickets]) if (!modes.has(t.id)) modes.set(t.id,'cancel');
  await ledger(c,modes,'cancel after partial manual',2,ids);
  for (const id of ids) same('cancelled event paid order status',(await detail(c,id)).order.status,'refunded');
}

export async function csv(c) {
  const e = await event(c,2500), t = await type(c,e,207,19);
  await publish(c,e);
  const file = new FormData();
  const rows = ['email,name,ticket_type',c.buyerEmail+',Guest A,'+t.name,c.buyerEmail+',Guest B,'+t.name];
  file.append('file',new Blob([rows.join('\r\n')+'\r\n'],{type:'text/csv'}),'tickets.csv');
  const imported = await post(200,e.path+'/attendees/import',c.owner,file);
  same('CSV import result',pick(imported,['imported','errors']),{imported:2,errors:[]});
  const tickets = (await pages('/me/tickets',c.buyer)).items;
  same('CSV ticket count',tickets.length,2);
  for (const t of tickets) {
    same('CSV ticket amounts',pick(t,ticketFields),unit(0,0,0),{ticket:t.id});
    same('CSV has no order',t.order_id??null,null,{ticket:t.id});
  }
  const entries = await ledger(c,new Map(),'CSV import',100,[]);
  same('CSV has no ledger entries',entries,[]);
}

export async function buyers(c) {
  const buyers = [c.buyer];
  for (let i=0;i<2;i++) {
    const batch = await Promise.all(Array.from({length:5},register));
    buyers.push(...batch.map(u=>u.token));
  }
  const e = await event(c,500), t = await type(c,e,101,9);
  await publish(c,e);
  const valid = new Set();
  const edits = [];
  let p=101, f=9, r=500;
  const ticketKey = u => JSON.stringify(pick(u,ticketFields));
  // states[k] is the price version in force after k edits; acked counts the
  // edits whose answer the client has read. An order sent after edit k was
  // acknowledged must carry states[k] or a later one (security round 3: the
  // earlier check accepted any version seen in the whole run).
  const states = [ticketKey(unit(p,f,r))];
  valid.add(states[0]);
  for (let i=0; i<12; i++) {
    p = 113+3*i;
    edits.push([t.path,{price_cents:p}]);
    states.push(ticketKey(unit(p,f,r)));
    f = 10+2*i;
    edits.push([t.path,{fee_cents:f}]);
    states.push(ticketKey(unit(p,f,r)));
    r = 900+71*i;
    edits.push([e.path,{tax_rate_bps:r}]);
    states.push(ticketKey(unit(p,f,r)));
  }
  for (const k of states) valid.add(k);
  let acked = 0;
  async function edit() {
    for (const [path,fields] of edits) { await patch(path,c.owner,fields); acked++; }
  }
  const ids = [];
  async function shop(token) {
    for (let round=0;round<4;round++) {
      const q=round+2;
      const lo = acked;
      const d = await create(c,e,[line(t,1),line(t,q-1)],token);
      // One edit can commit before its answer is read, so acked + 1 is the newest possible version.
      const inForce = new Set(states.slice(lo, acked + 2));
      ids.push(d.order.id);
      const paid = await pay(token,d.order.id);
      const read = await detail(c,d.order.id);
      checkOrder('concurrent payment response',paid,paid.tickets,'pay');
      same('concurrent ticket count',read.tickets.length,q,{order:d.order.id});
      const versions = [...new Set(read.tickets.map(ticketKey))];
      for (const v of versions) observe('observed ticket prices, fees and taxes',v);
      same('one price version per type per order',versions.length,1,{order:d.order.id,versions});
      same('concurrent ticket version exists',versions.every(k=>valid.has(k)),true,{order:d.order.id,versions});
      same('version in force when the order was sent (no stale price after an acknowledged edit)',versions.every(k=>inForce.has(k)),true,{order:d.order.id,versions,acknowledged:lo});
      for (const [phase,data] of [['created',d],['paid',paid],['read',read]]) {
        checkOrder('concurrent buyers',data,read.tickets,phase);
      }
    }
  }
  const actions = await Promise.allSettled([edit(),...buyers.map(shop)]);
  for (const action of actions) if (action.status === 'rejected') {
    if (action.reason.cause) throw action.reason;
    same('concurrent buy or edit completed',action.reason.message,'success');
  }
  await ledger(c,new Map(),'concurrent buyers',10,ids);
}

export async function differentTickets(c) {
  const e = await event(c,1375), t = await type(c,e,37,6);
  await publish(c,e);
  const paid = await buy(c,e,[[t,8,unit(37,6,1375)]],'disjoint refund fixture');
  const modes = new Map();
  const results = await Promise.all(paid.tickets.map(ticket=>
    http('POST',refundPath(c,paid.order.id),c.owner,{ticket_ids:[ticket.id]},fresh())));
  const after = await detail(c,paid.order.id);
  for (const [i,r] of results.entries()) {
    const t = paid.tickets[i];
    same('disjoint refund HTTP status',r.status,201,{ticket:t.id,error:r.data.error});
    modes.set(t.id,'manual');
    if (r.status===201) checkRefund('disjoint',r.data,[t],after);
  }
  same('all disjoint tickets refunded',after.order.status,'refunded');
  const entries = await ledger(c,modes,'disjoint refunds',3,[paid.order.id]);
  same('disjoint refund entry count',entries.filter(x=>x.type==='refund').length,paid.tickets.length);
}

export async function cancelRace(c) {
  const modes = new Map(), ids = [];
  for (let round=0;round<4;round++) {
    const e = await event(c,1250), t = await type(c,e,15,9);
    await publish(c,e);
    const paid = await buy(c,e,[[t,3,unit(15,9,1250)]],'cancel overlap fixture');
    ids.push(paid.order.id);
    const selected = paid.tickets[0];
    const manual = () => http('POST',refundPath(c,paid.order.id),c.owner,{ticket_ids:[selected.id]},fresh());
    const cancel = () => http('POST',e.path+'/cancel',c.owner);
    const [a,b] = round%2===0 ? await Promise.all([manual(),cancel()]) :
      (await Promise.all([cancel(),manual()])).reverse();
    same('overlapping cancellation HTTP status',b.status,200,{round,error:b.data.error});
    const ok = a.status===201 || (a.status===409 && ['already_refunded','invalid_order_state'].includes(a.data.error?.code));
    observe('manual refund in cancellation race',a.status===201?'applied':a.status+' '+a.data.error?.code);
    same('overlapping manual refund outcome',ok,true,{round,status:a.status,error:a.data.error});
    const after = await detail(c,paid.order.id);
    if (a.status===201) checkRefund('manual before cancel',a.data,[selected],after);
    for (const ticket of paid.tickets) modes.set(ticket.id,
      ticket.id===selected.id && a.status===201?'manual':'cancel');
    same('cancel race final status',after.order.status,'refunded',{round});
    await ledger(c,modes,'refund/cancel '+round,2,ids);
  }
}

export async function idempotency(c) {
  const e = await event(c,2500), a = await type(c,e,3,7), b = await type(c,e,77,6);
  await publish(c,e);
  const key = fresh(), bodies = [[line(a,2),line(b,1)],[line(b,1),line(a),line(a)]];
  const results = await Promise.all(Array.from({length:10},(_,i)=>
    http('POST',e.public+'/orders',c.buyer,{items:bodies[i%2]},key)));
  const successful = results.filter(x=>x.status===201);
  for (const x of results) {
    same('idempotent order status',x.status,201,{error:x.data.error});
    if (x.status===201) same('idempotent order original response',x.data,successful[0].data);
  }
  const list = (await pages(c.org+'/orders',c.owner)).items;
  same('idempotent order count',list.length,1);
  await ledger(c,new Map(),'simultaneous same order key',10,[]);
  if (!successful.length) return;
  const original = successful[0].data.order;
  const paid = await pay(c.buyer,original.id);
  const A = unit(3,7,2500), B = unit(77,6,2500);
  checkOrder('idempotent order',paid,[A,A,B],'paid');
  checkTickets('idempotent order',paid,new Map([[a.id,[A,A]],[b.id,[B]]]),'paid');
  await ledger(c,new Map(),'single payment after same order key',5,[original.id]);
  const refundKey = fresh(), ticket = paid.tickets[0], path = refundPath(c,original.id);
  const refunds = await Promise.all(Array.from({length:6},()=>
    http('POST',path,c.owner,{ticket_ids:[ticket.id]},refundKey)));
  const first = refunds.find(x=>x.status===201);
  for (const x of refunds) {
    same('idempotent refund status',x.status,201,{error:x.data.error});
    if (x.status===201) same('idempotent refund original response',x.data,first.data);
  }
  const after = await detail(c,original.id);
  if (first) checkRefund('same refund key',first.data,[ticket],after);
  const entries = await ledger(c,new Map([[ticket.id,'manual']]),'simultaneous same refund key',1,[original.id]);
  same('idempotent refund entry count',entries.filter(x=>x.type==='refund').length,1);
}
