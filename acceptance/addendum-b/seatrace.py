# Addendum B part 3: 8 simultaneous buyers asking for overlapping seats.
# No seat held twice; every answer 201 or 409 seat_unavailable.
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from concurrent.futures import ThreadPoolExecutor
o=user('own'); oid=org(o); e=event(o,oid); eid=e['id']
labels=[f"R{i}" for i in range(1,21)]
st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",{"name":"Race","price_cents":1000,"max_per_order":10,"seats":labels},o['token']); S=j['ticket_type']
publish(o,oid,eid)
us=[user('r') for _ in range(8)]
for rnd in range(3):
    # overlapping windows: client i asks seats i..i+2 within a block of 6
    base=rnd*6
    reqs=[[labels[base+((i+k)%6)] for k in range(3)] for i in range(8)]
    with ThreadPoolExecutor(8) as ex:
        res=list(ex.map(lambda a: order(a[0],eid,[{"ticket_type_id":S['id'],"seats":a[1]}]), zip(us,reqs)))
    sts=[s for s,_ in res]
    held=[]
    for (s,j),r in zip(res,reqs):
        if s==201: held+= [x.upper() for x in r]
    ok=all(s in (201,409) for s in sts) and len(held)==len(set(held)) and all(j['error']['code']=='seat_unavailable' for s,j in res if s==409)
    check(f"seats race round {rnd}: 8 overlapping buyers, no seat twice, only 201/409 seat_unavailable", ok, (sts,held))
st,j=req("GET",f"/events/{eid}/ticket-types/{S['id']}/seats?limit=100")
nheld=sum(1 for x in j['items'] if x['status']!='available')
st,ev=req("GET",f"/events/{eid}"); rem=ev['ticket_types'][0]['remaining']
check("seats race: remaining == available seats count", rem==20-nheld, (rem,nheld))
# identical seat, 8 buyers
with ThreadPoolExecutor(8) as ex:
    res=list(ex.map(lambda u: order(u,eid,[{"ticket_type_id":S['id'],"seats":["R19","R20"]}]), us))
sts=sorted(s for s,_ in res)
check("seats race: 8 buyers same 2 seats -> exactly one 201", sts.count(201)==1 and all(s==409 for s in sts if s!=201), sts)
summary()
