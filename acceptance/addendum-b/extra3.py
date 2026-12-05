# Addendum B part 4: transfer and ticket routes refuse anyone but the current holder.
# The org owner gets 404, no token gets 401, a missing to_email gets 400.
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
o=user('own'); oid=org(o); e=event(o,oid); st,t=tt(o,oid,e['id'],price_cents=0); publish(o,oid,e['id'])
b=user('b'); st,j=order(b,e['id'],[{'ticket_type_id':t['id'],'quantity':1}]); tk=j['tickets'][0]
st,j=req('GET',f"/tickets/{tk['id']}",None,o['token']); check('xfer: org owner GET /tickets/{id} not holder -> 404', st==404,(st,j))
st,j=req('POST',f"/tickets/{tk['id']}/transfer",{'to_email':'zz@example.com'},o['token']); check('xfer: org owner transfer not holder -> 404', st==404,(st,j))
st,j=req('POST',f"/tickets/{tk['id']}/transfer",{'to_email':'zz@example.com'}); check('xfer: no auth -> 401', st==401,(st,j))
st,j=req('POST',f"/tickets/{tk['id']}/transfer",{},b['token']); check('xfer: missing to_email -> 400', st==400,(st,j))
summary()
