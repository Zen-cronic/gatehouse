# Addendum B part 3: reserved seats: create and PATCH rules, seat map, buying, idempotency.
# Also seats with promo, fee, tax, transfer, refund, CSV, check-in and the waitlist.
import os, sys, subprocess, time; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from concurrent.futures import ThreadPoolExecutor
o=user('own'); oid=org(o); e=event(o,oid,tax=1300); eid=e['id']
b=user('b'); c=user('c'); w=user('w')
def seatmap(ttid, token=None):
    st,j=req("GET",f"/events/{eid}/ticket-types/{ttid}/seats?limit=100",None,token); return st,j
# create validation
for body,name in [({"seats":["A1"],"quantity":1},"both seats+quantity"),({"name":"x","price_cents":100},"neither"),
                  ({"seats":[]},"empty list"),({"seats":["A1","A1"]},"duplicate label"),({"seats":["A_1"]},"bad char"),
                  ({"seats":["ABCDEFGHIJK"]},"11 chars"),({"seats":[""]},"empty label"),({"seats":[f"S{i}" for i in range(5001)]},"5001 seats")]:
    b2={"name":"S","price_cents":100}; b2.update(body)
    st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",b2,o['token'])
    check(f"seats: create invalid ({name}) 400", st==400,(st,str(j)[:200]))
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"dupcase","price_cents":100,"seats":["a1","A1"]},o['token'])
dupcase=(st,j)
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"Seated","price_cents":2000,"fee_cents":300,"max_per_order":3,"seats":["A1","A2","A3","BAL-3","b4","C5"]},o['token'])
S=(j or {}).get('ticket_type',j)
check("seats: create seated 201, quantity=6, seated true, remaining 6", st==201 and S.get('quantity')==6 and S.get('seated') is True and S.get('remaining')==6,(st,j))
st,u=tt(o,oid,eid,price_cents=500)
check("seats: unseated type has seated false", u.get('seated') is False, u)
st,j=req("PATCH",f"/orgs/{oid}/events/{eid}/ticket-types/{S['id']}",{"quantity":10},o['token']); check("seats: PATCH quantity on seated 400", st==400,(st,j))
st,j=req("PATCH",f"/orgs/{oid}/events/{eid}/ticket-types/{S['id']}",{"seats":["Z1"]},o['token']); check("seats: PATCH seats on seated 400", st==400,(st,j))
st,j=req("PATCH",f"/orgs/{oid}/events/{eid}/ticket-types/{S['id']}",{"price_cents":2000},o['token']); check("seats: PATCH price on seated 200", st==200,(st,j))
st,j=req("PATCH",f"/orgs/{oid}/events/{eid}/ticket-types/{u['id']}",{"seats":["Z1"]},o['token']); check("seats: PATCH seats onto unseated 400", st==400,(st,j))
st,j=seatmap(S['id']); check("seats: seat map 404 before publish", st==404,(st,j))
publish(o,oid,eid)
st,j=seatmap(S['id'])
check("seats: seat map public, creation order, all available", st==200 and [x['label'] for x in j['items']]==["A1","A2","A3","BAL-3","b4","C5"] and all(x['status']=='available' for x in j['items']) and 'next_cursor' in j,(st,j))
st,j=req("GET",f"/events/{eid}/ticket-types/{S['id']}/seats?limit=2"); 
st2,j2=req("GET",f"/events/{eid}/ticket-types/{S['id']}/seats?limit=2&cursor={j.get('next_cursor')}")
check("seats: seat map paginates", len(j['items'])==2 and j2['items'][0]['label']=="A3",(j,j2))
# order validation
for line,name in [({"ticket_type_id":S['id'],"quantity":1},"quantity on seated"),({"ticket_type_id":u['id'],"seats":["A1"]},"seats on unseated"),
                  ({"ticket_type_id":S['id'],"seats":["Z9"]},"unknown label"),({"ticket_type_id":S['id'],"seats":["A1","a1"]},"same seat twice (case)")]:
    st,j=order(b,eid,[line]); check(f"seats: order {name} 400 validation_error", st==400 and j['error']['code']=='validation_error',(st,j))
st,j=order(b,eid,[{"ticket_type_id":S['id'],"seats":["A1"]},{"ticket_type_id":S['id'],"seats":["A1"]}])
check("seats: same seat twice across lines 400", st==400 and j['error']['code']=='validation_error',(st,j))
st,j=order(b,eid,[{"ticket_type_id":S['id'],"seats":["A1","A2","A3","b4"]}])
check("seats: max_per_order counts seats (4>3) 400 max_per_order_exceeded", st==400 and j['error']['code']=='max_per_order_exceeded',(st,j))
# promo + fee + tax on seats: 25% of 2000 = 500 -> 1500+300=1800*.13=234 ; 2 seats total 4068
st,p=promo(o,oid,eid,code="SEAT-25",discount_type="percent",discount_value=25,ticket_type_ids=[S['id']])
k=uuid.uuid4().hex
st,j=order(b,eid,[{"ticket_type_id":S['id'],"seats":["a2","bal-3"]}],promo="seat-25",idem=k); OB=j.get('order',{})
check("seats: order with seats (case-insensitive) 201, quantity 2, totals 4000/1000/600/468/4068", st==201 and (OB.get('subtotal_cents'),OB.get('discount_cents'),OB.get('fees_cents'),OB.get('tax_cents'),OB.get('total_cents'))==(4000,1000,600,468,4068),(st,j))
check("seats: order item quantity = number of seats", any(it.get('quantity')==2 for it in OB.get('items',[])), OB.get('items'))
st,j2=order(b,eid,[{"ticket_type_id":S['id'],"seats":["BAL-3","A2"]}],promo="seat-25",idem=k)
check("seats: idempotent replay with seats reordered -> same order", st==201 and j2['order']['id']==OB['id'],(st,j2))
st,j3=order(b,eid,[{"ticket_type_id":S['id'],"seats":["A2","A3"]}],promo="seat-25",idem=k)
check("seats: same key different seats 409 idempotency_conflict", st==409 and j3['error']['code']=='idempotency_conflict',(st,j3))
st,j=seatmap(S['id']); m={x['label']:x['status'] for x in j['items']}
check("seats: held seats show held", m.get('A2')=='held' and m.get('BAL-3')=='held' and m.get('A1')=='available',m)
st,j=req("GET",f"/events/{eid}"); rem=[x for x in j['ticket_types'] if x['id']==S['id']][0]['remaining']
check("seats: remaining = available seats (4)", rem==4, rem)
st,j=order(c,eid,[{"ticket_type_id":S['id'],"seats":["A1","A2"]}])
check("seats: partly unavailable 409 seat_unavailable", st==409 and j['error']['code']=='seat_unavailable',(st,j))
st,j=seatmap(S['id']); m={x['label']:x['status'] for x in j['items']}
check("seats: nothing held after 409 (A1 still available)", m.get('A1')=='available',m)
st,pj=pay(b,OB['id']); T=pj['tickets']
check("seats: tickets carry seat labels as created", sorted(t.get('seat') for t in T)==["A2","BAL-3"] and all((t['price_paid_cents'],t['fee_cents'],t['tax_cents'])==(1500,300,234) for t in T),T)
st,j=seatmap(S['id']); m={x['label']:x['status'] for x in j['items']}
check("seats: paid seats show sold", m.get('A2')=='sold' and m.get('BAL-3')=='sold',m)
st,j=order(c,eid,[{"ticket_type_id":u['id'],"quantity":1}]); 
check("seats: unseated ticket has seat null (pending order tickets n/a) ", st==201,(st,j))
st,pu=pay(c,j['order']['id']); check("seats: unseated tickets seat null", all(t.get('seat',"missing") is None for t in pu['tickets']), pu['tickets'])
# transfer keeps seat
ta=[t for t in T if t['seat']=="A2"][0]; tb=[t for t in T if t['seat']=="BAL-3"][0]
st,j=req("POST",f"/tickets/{ta['id']}/transfer",{"to_email":c['email']},b['token'])
check("seats: transferred ticket keeps seat", st==200 and j['ticket'].get('seat')=="A2",(st,j))
# attendees/check-in/csv show seat
st,j=req("GET",f"/orgs/{oid}/events/{eid}/attendees",None,o['token'])
check("seats: attendee list shows seat", any(x.get('seat')=="A2" for x in j['items']), j['items'][:2])
st,csv=req("GET",f"/orgs/{oid}/events/{eid}/attendees.csv",None,o['token'],raw=True)
hdr=csv.splitlines()[0].split(',') if csv else []
check("seats: CSV has seat column right after ticket_type", 'seat' in hdr and 'ticket_type' in hdr and hdr.index('seat')==hdr.index('ticket_type')+1, hdr)
check("seats: CSV row shows BAL-3", "BAL-3" in csv, csv[:300])
st,j=req("POST",f"/orgs/{oid}/events/{eid}/check-in",{"code":tb['code']},o['token'])
check("seats: check-in response shows seat", st==200 and (j.get('ticket') or j).get('seat')=="BAL-3",(st,j))
# refund transferred seated ticket: amount 1500+234=1734 ; seat freed -> waitlist? not sold out -> available
st,j=req("POST",f"/orgs/{oid}/orders/{OB['id']}/refunds",{"ticket_ids":[ta['id']]},o['token'],uuid.uuid4().hex)
check("seats: refund transferred seated ticket 1734", st==201 and j['refund']['amount_cents']==1734,(st,j))
st,j=seatmap(S['id']); m={x['label']:x['status'] for x in j['items']}
check("seats: refunded seat available again", m.get('A2')=='available', m)
# CSV import seated rows invalid
open(os.path.join(TMP,'imps.csv'),'w').write(f"email,name,ticket_type\nq@example.com,Q,Seated\n")
out=subprocess.run(["curl","-s","-H","Authorization: Bearer "+o['token'],"-F","file=@"+os.path.join(TMP,'imps.csv')+";type=text/csv",f"{BASE}/orgs/{oid}/events/{eid}/attendees/import"],capture_output=True,text=True).stdout
oj=json.loads(out) if out.startswith('{') else {}
check("seats: CSV import seated row reported in errors", oj.get('imported')==0 and len(oj.get('errors',[]))==1, out)
# waitlist: sell out, then free seat goes to first in line as pending order for that seat
avail=[l for l,s in m.items() if s=='available']
x=user('x'); st,j=order(x,eid,[{"ticket_type_id":S['id'],"seats":avail[:3]}]); ox1=j
y=user('y'); st,j=order(y,eid,[{"ticket_type_id":S['id'],"seats":avail[3:]}]) if len(avail)>3 else (None,None)
st,j=req("GET",f"/events/{eid}"); rem=[t for t in j['ticket_types'] if t['id']==S['id']][0]['remaining']
check("seats: sold out remaining 0", rem==0, (rem,avail,ox1))
st,j=req("POST",f"/events/{eid}/ticket-types/{S['id']}/waitlist",None,w['token']); check("seats: waitlist join on sold-out seated", st==201,(st,j))
freed=avail[0]
req("POST",f"/orders/{ox1['order']['id']}/cancel",None,x['token'])
st,j=req("GET","/me/orders",None,w['token']); wo=[q for q in j['items'] if q['event_id']==eid]
woid=wo[0]['id'] if wo else None
st,wj=req("GET",f"/orders/{woid}",None,w['token']) if woid else (None,{})
seats_w=[t.get('seat') for t in wj.get('tickets',[])]
# no promo; 2000+300=2300*.13=299 -> 2599
check("seats: waitlist promoted pending order for one freed seat, no promo, total 2599", wo and wo[0]['status']=='pending' and wo[0]['total_cents']==2599, (wo,wj))
st,j=seatmap(S['id']); m2={x['label']:x['status'] for x in j['items']}
check("seats: of 3 freed seats, 1 held by waitlist, 2 available", sorted(m2[l] for l in avail[:3])==['available','available','held'], m2)
st,pw=pay(w,woid); check("seats: promoted order pays, ticket has a seat from freed set", st==200 and pw['tickets'][0].get('seat') in avail[:3], (st,pw))
summary()
