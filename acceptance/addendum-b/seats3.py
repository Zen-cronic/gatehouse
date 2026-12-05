# Addendum B part 3: seat limits (5,000 seats, 10-character labels), seat map paging, mixed orders.
# Also transfer, refund and rebuy of one seat at once, and wider seat races.
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from concurrent.futures import ThreadPoolExecutor
o=user('own'); oid=org(o); e=event(o,oid,tax=1300); eid=e['id']
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"Big","price_cents":100,"seats":[f"K{i}" for i in range(5000)]},o['token'])
check("seats3: 5000 seats accepted, quantity 5000", st==201 and j['ticket_type']['quantity']==5000,(st,str(j)[:200]))
big=j['ticket_type']
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"Ten","price_cents":100,"seats":["ABCDEFGHIJ","x-1"]},o['token'])
check("seats3: 10-char label ok", st==201,(st,j))
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"N","price_cents":100,"seats":"A1"},o['token']); check("seats3: seats not a list 400", st==400,(st,j))
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"N2","price_cents":100,"seats":[1,2]},o['token']); check("seats3: seats non-string 400", st==400,(st,j))
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"Mix","price_cents":1000,"fee_cents":200,"seats":["M1","M2","M3"]},o['token']); M=j['ticket_type']
st,U=tt(o,oid,eid,price_cents=500,fee_cents=50)
publish(o,oid,eid)
st,j=req("GET",f"/events/{eid}/ticket-types/{big['id']}/seats")
check("seats3: seat map default limit 50", len(j['items'])==50 and j['next_cursor'],len(j['items']))
st,j=req("GET",f"/events/{eid}/ticket-types/{big['id']}/seats?limit=0"); check("seats3: seat map limit 0 -> 400", st==400,(st,j))
st,j=req("GET",f"/events/{eid}/ticket-types/{big['id']}/seats?cursor=bogus"); check("seats3: seat map bad cursor -> 400", st==400,(st,j))
st,j=req("GET",f"/events/{eid}/ticket-types/{U['id']}/seats"); print("INFO seat map on unseated type ->",st,str(j)[:150])
b=user('b')
for bad,name in [({"ticket_type_id":M['id'],"seats":[]},"empty seats"),({"ticket_type_id":M['id'],"seats":"M1"},"seats string"),({"ticket_type_id":M['id'],"seats":["M1"],"quantity":1},"seats+quantity")]:
    st,j=order(b,eid,[bad]); check(f"seats3: order {name} -> 400", st==400,(st,j))
# mixed order: 2 seats M + 3 unseated; per M: 1000+200=1200 tax 156 ; per U: 500+50=550 tax 71.5->72
st,j=order(b,eid,[{"ticket_type_id":M['id'],"seats":["m3","M1"]},{"ticket_type_id":U['id'],"quantity":3}]); O=j.get('order',{})
check("seats3: mixed seated+unseated order totals 3500/0/550/528/4578", st==201 and (O['subtotal_cents'],O['discount_cents'],O['fees_cents'],O['tax_cents'],O['total_cents'])==(3500,0,550,528,4578),(st,O))
st,pj=pay(b,O['id'])
seats=sorted([str(t.get('seat')) for t in pj['tickets']])
check("seats3: seats M1,M3 + 3 null", seats==["M1","M3","None","None","None"], seats)
st,csv=req("GET",f"/orgs/{oid}/events/{eid}/attendees.csv",None,o['token'],raw=True)
rows=csv.splitlines(); hdr=rows[0].split(',')
check("seats3: CSV header order", hdr[:7]==['ticket_id','email','name','ticket_type','seat','status','checked_in_at'], hdr)
# owner GET order sees seats; staff check-in seated
s=user('s'); req("POST",f"/orgs/{oid}/members",{"email":s['email'],"role":"staff"},o['token'])
tM=[t for t in pj['tickets'] if t.get('seat')=="M1"][0]
st,j=req("POST",f"/orgs/{oid}/events/{eid}/check-in",{"code":tM['code']},s['token']); check("seats3: staff check-in seated shows seat", st==200 and j['ticket']['seat']=="M1",(st,j))
st,j=req("POST",f"/orgs/{oid}/orders/{O['id']}/refunds",{"ticket_ids":[tM['id']]},o['token'],uuid.uuid4().hex)
check("seats3: refund checked-in seated 409 ticket_checked_in", st==409 and j['error']['code']=='ticket_checked_in',(st,j))
st,m=req("GET",f"/events/{eid}/ticket-types/{M['id']}/seats"); mm={x['label']:x['status'] for x in m['items']}
check("seats3: checked-in seat still sold", mm['M1']=='sold' and mm['M2']=='available', mm)
# race: transfer + refund + order on seated ticket
tM3=[t for t in pj['tickets'] if t.get('seat')=="M3"][0]; c=user('c')
with ThreadPoolExecutor(3) as ex:
    a=ex.submit(req,"POST",f"/tickets/{tM3['id']}/transfer",{"to_email":c['email']},b['token'])
    r=ex.submit(req,"POST",f"/orgs/{oid}/orders/{O['id']}/refunds",{"ticket_ids":[tM3['id']]},o['token'],uuid.uuid4().hex)
    q=ex.submit(order,c,eid,[{"ticket_type_id":M['id'],"seats":["M3"]}])
    a,r,q=a.result(),r.result(),q.result()
ok=r[0]==201 and r[1]['refund']['amount_cents']==1356 and (a[0]==200 or (a[0]==409 and a[1]['error']['code']=='ticket_void')) and q[0] in (201,409)
check("seats3 race: transfer+refund(1356)+rebuy seat M3", ok, (a[0],r[0],q[0],str(r[1])[:200]))
st,m=req("GET",f"/events/{eid}/ticket-types/{M['id']}/seats"); mm={x['label']:x['status'] for x in m['items']}
check("seats3: M3 status consistent with rebuy result", mm['M3']==('held' if q[0]==201 else 'available'), (mm,q[0]))
# big-type concurrency: 8 clients each 10 seats random overlapping
import random
us=[user('z') for _ in range(8)]
held=[]
for rnd in range(3):
    pool=[f"K{i}" for i in range(rnd*30, rnd*30+30)]
    reqs=[random.sample(pool,10) for _ in us]
    with ThreadPoolExecutor(8) as ex: res=list(ex.map(lambda a: order(a[0],eid,[{"ticket_type_id":big['id'],"seats":a[1]}]), zip(us,reqs)))
    for (s_,j_),rq in zip(res,reqs):
        if s_==201: held+=rq
    bad=[s_ for s_,_ in res if s_ not in (201,409)]
    check(f"seats3 race big round {rnd}: only 201/409", not bad, [s_ for s_,_ in res])
check("seats3 race big: no seat held twice", len(held)==len(set(held)), len(held))
summary()
