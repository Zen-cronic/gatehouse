# Addendum B: waits until the API accepts a seated ticket type, then exits.
# Used to start seats.py once seats was deployed.
import os, sys, time; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
deadline=time.time()+660
while time.time()<deadline:
    try:
        if True:
            st,h=req("GET","/health")
            if st==200:
                o=user('p'); oid=org(o); e=event(o,oid)
                st,j=req("POST",f"/orgs/{oid}/events/{e['id']}/ticket-types",{"name":"p","price_cents":1,"seats":["A1"]},o['token'])
                if st==201 and 'seated' in json.dumps(j): print("READY",time.strftime('%T'),j); sys.exit(0)
    except Exception as ex: pass
    time.sleep(8)
print("TIMEOUT",time.strftime('%T'))
