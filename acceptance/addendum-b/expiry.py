# Addendum B: an expired order releases its promo redemption and seats; the waitlist takes one seat.
# Waits ORDER_HOLD_SECONDS (600 by default).
import os, sys, time; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
o=user('own'); oid=org(o); e=event(o,oid,tax=1300); eid=e['id']
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"S","price_cents":2000,"fee_cents":300,"seats":["E1","E2"]},o['token']); S=j['ticket_type']
st,U=tt(o,oid,eid,price_cents=1000,fee_cents=100,quantity=5)
publish(o,oid,eid)
st,p=promo(o,oid,eid,code="EXP-10",discount_type="percent",discount_value=10,max_redemptions=1); p=p['promo_code']
b=user('b'); c=user('c'); w=user('w')
# b holds both seats with promo (redemption 1, exhausted)
st,ob=order(b,eid,[{"ticket_type_id":S['id'],"seats":["E1","E2"]},{"ticket_type_id":U['id'],"quantity":1}],promo="EXP-10"); ob=ob['order']
print("order",ob['id'],ob['expires_at'],ob['total_cents'],flush=True)
st,j=order(c,eid,[{"ticket_type_id":U['id'],"quantity":1}],promo="EXP-10")
check("expiry: pre - code exhausted for others", st==409 and j['error']['code']=='promo_code_exhausted',(st,j))
st,j=req("POST",f"/events/{eid}/ticket-types/{S['id']}/waitlist",None,w['token']); check("expiry: pre - waitlist join", st==201,(st,j))
exp=ob['expires_at']
import datetime
t=datetime.datetime.strptime(exp,"%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc)
while datetime.datetime.now(datetime.timezone.utc) < t: time.sleep(5)
st,j=pay(b,ob['id'])
check("expiry: pay after expires_at 409 invalid_order_state", st==409 and j['error']['code']=='invalid_order_state',(st,j))
time.sleep(20)
st,j=req("GET",f"/orders/{ob['id']}",None,b['token']); check("expiry: order expired", j['order']['status']=='expired', j['order'])
st,j=req("GET",f"/orgs/{oid}/events/{eid}/promo-codes",None,o['token'])
check("expiry: redemption released (0)", j['items'][0]['redemptions']==0, j['items'])
st,m=req("GET",f"/events/{eid}/ticket-types/{S['id']}/seats"); mm={x['label']:x['status'] for x in m['items']}
check("expiry: one freed seat held for waitlist, the other available", sorted(mm.values())==['available','held'], mm)
st,j=req("GET","/me/orders",None,w['token']); wo=[q for q in j['items'] if q['event_id']==eid]
check("expiry: waitlist promoted order 2000+300+299=2599 no promo", wo and wo[0]['total_cents']==2599 and wo[0]['discount_cents']==0, wo)
st,j=order(b,eid,[{"ticket_type_id":U['id'],"quantity":1}],promo="EXP-10")
check("expiry: same user can use code again after expiry", st==201 and j['order']['discount_cents']==100,(st,j))
summary()
