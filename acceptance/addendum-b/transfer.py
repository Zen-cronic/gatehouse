# Addendum B part 4: ticket transfers: who sees the code, limits, void and checked-in tickets.
# Also refunds of transferred tickets and the three races in the spec.
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from concurrent.futures import ThreadPoolExecutor
o=user('own'); oid=org(o); e=event(o,oid,tax=1300); eid=e['id']
st,t1=tt(o,oid,eid,price_cents=1999,fee_cents=250)
publish(o,oid,eid)
b=user('b'); c=user('c'); d=user('d')
st,j=order(b,eid,[{"ticket_type_id":t1['id'],"quantity":5}]); O=j['order']; st,pj=pay(b,O['id']); T=pj['tickets']
tk=T[0]; old=tk['code']
st,j=req("GET",f"/tickets/{tk['id']}",None,b['token']); check("xfer: holder GET ticket 200", st==200 and (j.get('ticket') or j)['id']==tk['id'],(st,j))
st,j=req("GET",f"/tickets/{tk['id']}",None,c['token']); check("xfer: non-holder GET 404", st==404,(st,j))
st,j=req("POST",f"/tickets/{tk['id']}/transfer",{"to_email":"not-an-email"},b['token']); check("xfer: invalid email 400", st==400,(st,j))
st,j=req("POST",f"/tickets/{tk['id']}/transfer",{"to_email":b['email'].upper()},b['token']); check("xfer: same email (case) 400", st==400,(st,j))
st,j=req("POST",f"/tickets/{tk['id']}/transfer",{"to_email":c['email'].upper()},b['token'])
X=(j or {}).get('ticket',j) if isinstance(j,dict) else j
check("xfer: transfer response hides new code from old holder", 'code' not in X or X['code'] is None, X)
X['code']=req("GET",f"/tickets/{tk['id']}",None,c['token'])[1]['ticket']['code']
check("xfer: transfer 200, new code, count 1, same id/cost", st==200 and X['id']==tk['id'] and X['code']!=old and X['transfer_count']==1 and (X['price_paid_cents'],X['fee_cents'],X['tax_cents'])==(1999,250,292) and X['order_id']==O['id'], (st,j))
check("xfer: holder_email = to_email", X.get('holder_email','').lower()==c['email'], X)
st,j=req("GET",f"/tickets/{tk['id']}",None,b['token']); check("xfer: buyer (prev holder) GET now 404", st==404,(st,j))
st,j=req("GET",f"/tickets/{tk['id']}",None,c['token']); check("xfer: new holder GET 200 with code", st==200 and (j.get('ticket') or j).get('code')==X['code'],(st,j))
st,j=req("GET","/me/tickets",None,c['token']); check("xfer: new holder sees in /me/tickets", any(x['id']==tk['id'] for x in j['items']),j)
st,j=req("GET","/me/tickets",None,b['token']); check("xfer: prev holder no longer in /me/tickets", not any(x['id']==tk['id'] for x in j['items']) and len(j['items'])==4,j)
st,j=req("GET",f"/orders/{O['id']}",None,b['token'])
mine=[x for x in j['tickets'] if x['id']==tk['id']][0]
check("xfer: buyer order view: transferred ticket has no code, holder_email shown", ('code' not in mine or mine['code'] is None) and mine['holder_email'].lower()==c['email'] and all(x.get('code') for x in j['tickets'] if x['id']!=tk['id']), mine)
st,j=req("GET","/me/orders",None,b['token'])
oo=[x for x in j['items'] if (x.get('order') or x)['id']==O['id']]
txt=json.dumps(oo)
check("xfer: /me/orders doesn't leak new code", X['code'] not in txt, txt[:500])
st,j=req("GET",f"/orgs/{oid}/orders/{O['id']}" ,None,o['token'])
st,j=req("GET",f"/orders/{O['id']}",None,o['token'])
ot=[x for x in j['tickets'] if x['id']==tk['id']][0]
check("xfer: owner order view sees new code", ot.get('code')==X['code'], ot)
st,j=req("POST",f"/orgs/{oid}/events/{eid}/check-in",{"code":old},o['token']); check("xfer: old code check-in 404", st==404,(st,j))
st,j=req("GET",f"/orgs/{oid}/events/{eid}/attendees",None,o['token'])
check("xfer: attendee list shows current holder", any(x['id']==tk['id'] and x['holder_email'].lower()==c['email'] for x in j['items']), j['items'][:2])
st,csv=req("GET",f"/orgs/{oid}/events/{eid}/attendees.csv",None,o['token'],raw=True)
line=[l for l in csv.splitlines() if tk['id'] in l]
check("xfer: CSV export shows current holder", line and c['email'] in line[0].lower(), line)
# chain to 3 then 4th
st,j=req("POST",f"/tickets/{tk['id']}/transfer",{"to_email":d['email']},c['token']); check("xfer: 2nd transfer", st==200,(st,j))
st,j=req("POST",f"/tickets/{tk['id']}/transfer",{"to_email":"z1@example.com"},d['token']); check("xfer: 3rd transfer", st==200 and (j.get('ticket') or j)['transfer_count']==3,(st,j))
z=None
# register z1? can't (email fixed) -> register new user with that email
st,zj=req("POST","/auth/register",{"email":"z1-"+uuid.uuid4().hex[:6]+"@example.com","password":"correct-horse-1","name":"z"})
# test limit via a fresh ticket chain instead
tk2=T[1]; holders=[b]
us=[user('h') for _ in range(4)]
cur=b
for i,u in enumerate(us):
    st,j=req("POST",f"/tickets/{tk2['id']}/transfer",{"to_email":u['email']},cur['token'])
    if i<3: cur=u
    last=(st,j)
check("xfer: 4th transfer 409 transfer_limit_reached", last[0]==409 and last[1]['error']['code']=='transfer_limit_reached', last)
# refund transferred ticket -> void for new holder; refund goes to buyer; amount 2291
st,j=req("POST",f"/orgs/{oid}/orders/{O['id']}/refunds",{"ticket_ids":[tk2['id']]},o['token'],uuid.uuid4().hex)
check("xfer: refund transferred ticket 201 amount 2291 (price+tax)", st==201 and j['refund']['amount_cents']==2291,(st,j))
st,j=req("GET",f"/tickets/{tk2['id']}",None,cur['token']); tt2=(j.get('ticket') or j)
check("xfer: transferred+refunded ticket void for new holder, refunded_cents 2291", st==200 and tt2['status']=='void' and tt2['refunded_cents']==2291,(st,j))
st,j=req("POST",f"/tickets/{tk2['id']}/transfer",{"to_email":"q@example.com"},cur['token']); check("xfer: void ticket 409 ticket_void", st==409 and j['error']['code']=='ticket_void',(st,j))
# checked in
tk3=T[2]; req("POST",f"/orgs/{oid}/events/{eid}/check-in",{"code":tk3['code']},o['token'])
st,j=req("POST",f"/tickets/{tk3['id']}/transfer",{"to_email":"q@example.com"},b['token']); check("xfer: checked-in 409 ticket_checked_in", st==409 and j['error']['code']=='ticket_checked_in',(st,j))
# ledger summary after transfer+refund: gross 5*2541=12705, refunded 2291, net 10414, fees 1250, tax 1460-292=1168
st,L=req("GET",f"/orgs/{oid}/ledger",None,o['token']); S=L['summary']
check("xfer: ledger summary after transferred refund", (S['gross_cents'],S['refunded_cents'],S['net_cents'],S.get('fees_cents'),S.get('tax_cents'))==(12705,2291,10414,1250,1168), S)
# races: two transfers same ticket
tk4=T[3]
with ThreadPoolExecutor(8) as ex:
    res=list(ex.map(lambda i: req("POST",f"/tickets/{tk4['id']}/transfer",{"to_email":f"r{i}-{uuid.uuid4().hex[:5]}@example.com"},b['token']), range(8)))
sts=sorted(s for s,_ in res)
check("xfer race: 8 transfers same ticket -> 1x200, rest 404", sts.count(200)==1 and all(s==404 for s in sts if s!=200), sts)
# transfer vs check-in old code
e3=event(o,oid); st,t3=tt(o,oid,e3['id'],price_cents=100); publish(o,oid,e3['id'])
st,j=order(b,e3['id'],[{"ticket_type_id":t3['id'],"quantity":10}]); st,pj3=pay(b,j['order']['id'])
bad=[]
for t in pj3['tickets'][:5]:
    with ThreadPoolExecutor(2) as ex:
        f1=ex.submit(req,"POST",f"/tickets/{t['id']}/transfer",{"to_email":c['email']},b['token'])
        f2=ex.submit(req,"POST",f"/orgs/{oid}/events/{e3['id']}/check-in",{"code":t['code']},o['token'])
        r1,r2=f1.result(),f2.result()
    ok=(r1[0]==200 and r2[0]==404) or (r2[0]==200 and r1[0]==409 and r1[1]['error']['code']=='ticket_checked_in')
    if not ok: bad.append((r1,r2))
check("xfer race: transfer vs check-in x5", not bad, bad)
bad=[]
for t in pj3['tickets'][5:10]:
    with ThreadPoolExecutor(2) as ex:
        f1=ex.submit(req,"POST",f"/tickets/{t['id']}/transfer",{"to_email":c['email']},b['token'])
        f2=ex.submit(req,"POST",f"/orgs/{oid}/orders/{t['order_id']}/refunds",{"ticket_ids":[t['id']]},o['token'],uuid.uuid4().hex)
        r1,r2=f1.result(),f2.result()
    ok=(r2[0]==201) and (r1[0]==200 or (r1[0]==409 and r1[1]['error']['code']=='ticket_void'))
    if not ok: bad.append((r1,r2))
check("xfer race: transfer vs refund x5", not bad, bad)
# transfer_closed: draft/cancelled/started
e4=event(o,oid); st,t4=tt(o,oid,e4['id'],price_cents=0); publish(o,oid,e4['id'])
st,j=order(b,e4['id'],[{"ticket_type_id":t4['id'],"quantity":2}]); tks=j['tickets']
req("POST",f"/orgs/{oid}/events/{e4['id']}/cancel",None,o['token'])
st,j=req("POST",f"/tickets/{tks[0]['id']}/transfer",{"to_email":c['email']},b['token'])
check("xfer: cancelled event -> 409 (ticket_void or transfer_closed)", st==409 and j['error']['code'] in ('transfer_closed','ticket_void'),(st,j))
summary()
