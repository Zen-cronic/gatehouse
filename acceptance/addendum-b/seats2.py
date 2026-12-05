# Addendum B part 3: a refund-freed seat goes to the waitlist, event cancel with seats.
# Also a race of a cancel against new buyers for the same seat.
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from concurrent.futures import ThreadPoolExecutor
o=user('own'); oid=org(o); e=event(o,oid,tax=1000); eid=e['id']
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"dc","price_cents":100,"seats":["a1","A1"]},o['token'])
print("INFO dupcase labels a1/A1 ->",st,str(j)[:200])
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"W","price_cents":1000,"fee_cents":100,"seats":["S1","S2"]},o['token']); S=j['ticket_type']
publish(o,oid,eid)
b=user('b'); w=user('w'); r=user('r')
st,j=order(b,eid,[{"ticket_type_id":S['id'],"seats":["S1","S2"]}]); st,pj=pay(b,j['order']['id']); T=pj['tickets']
req("POST",f"/events/{eid}/ticket-types/{S['id']}/waitlist",None,w['token'])
t2=[t for t in T if t['seat']=="S2"][0]
st,j=req("POST",f"/orgs/{oid}/orders/{pj['order']['id']}/refunds",{"ticket_ids":[t2['id']]},o['token'],uuid.uuid4().hex)
# 1000 + tax (1100*0.1=110) = 1110
check("seats2: refund seated = 1110 (fee kept)", st==201 and j['refund']['amount_cents']==1110,(st,j))
st,j=req("GET","/me/orders",None,w['token']); wo=[q for q in j['items'] if q['event_id']==eid]
st,wj=req("GET",f"/orders/{wo[0]['id']}",None,w['token']) if wo else (0,{})
st,m=req("GET",f"/events/{eid}/ticket-types/{S['id']}/seats")
mm={x['label']:x['status'] for x in m['items']}
check("seats2: refund-freed seat S2 goes to waitlist as held (not available)", wo and mm.get('S2')=='held', (wo,mm,wj))
st,j=order(r,eid,[{"ticket_type_id":S['id'],"seats":["S2"]}])
check("seats2: public buyer can't take waitlist-held seat 409 seat_unavailable", st==409 and j['error']['code']=='seat_unavailable',(st,j))
st,pw=pay(w,wo[0]['id']); 
check("seats2: promoted ticket seat S2", pw['tickets'][0].get('seat')=="S2", pw)
# cancel event: refunds incl fee: S1 ticket 1000+100+110=1210 ; w ticket 1210
st,j=req("POST",f"/orgs/{oid}/events/{eid}/cancel",None,o['token'])
st,L=req("GET",f"/orgs/{oid}/ledger",None,o['token']); Sm=L['summary']
# gross 2*1210 + 1210 = 3630 ; refunded 1110+1210+1210=3530 ; net 100 ; fees 300-200=100 ; tax 330-330=0
check("seats2: ledger after cancel", (Sm['gross_cents'],Sm['refunded_cents'],Sm['net_cents'],Sm.get('fees_cents'),Sm.get('tax_cents'))==(3630,3530,100,100,0), Sm)
# race: cancel order vs new buyers for same seat
e2=event(o,oid); st,j=req("POST",f"/orgs/{oid}/events/{e2['id']}/ticket-types",{"name":"R","price_cents":500,"seats":["X1"]},o['token']); R=j['ticket_type']; publish(o,oid,e2['id'])
bad=[]
for i in range(4):
    h=user('h'); st,j=order(h,e2['id'],[{"ticket_type_id":R['id'],"seats":["X1"]}]); hid=j['order']['id']
    us=[user('q') for _ in range(6)]
    with ThreadPoolExecutor(7) as ex:
        fc=ex.submit(req,"POST",f"/orders/{hid}/cancel",None,h['token'])
        fs=[ex.submit(order,u,e2['id'],[{"ticket_type_id":R['id'],"seats":["X1"]}]) for u in us]
        res=[f.result() for f in fs]; c=fc.result()
    sts=[s for s,_ in res]
    if c[0]!=200 or sts.count(201)>1 or any(s not in (201,409) for s in sts): bad.append((c[0],sts))
    # cancel winner to reset
    for (s,j),u in zip(res,us):
        if s==201: req("POST",f"/orders/{j['order']['id']}/cancel",None,u['token'])
check("seats2 race: cancel vs 6 buyers same seat x4: <=1 winner, only 201/409", not bad, bad)
summary()
