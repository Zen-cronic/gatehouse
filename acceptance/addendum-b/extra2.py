# Addendum B: the ticket.transferred webhook is attempted, malformed promo_code values, promo PATCH edges.
# Short follow-up to promo.py and transfer.py.
import os, sys, time; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
o=user('own'); oid=org(o); b=user('b'); c=user('c')
st,wh=req("POST",f"/orgs/{oid}/webhooks",{"url":"https://1.1.1.1/hook","events":["ticket.transferred"]},o['token']); whid=wh['webhook']['id']
e=event(o,oid); st,t=tt(o,oid,e['id'],price_cents=0); publish(o,oid,e['id'])
st,j=order(b,e['id'],[{"ticket_type_id":t['id'],"quantity":2}]); tk=j['tickets'][0]
st,j=req("POST",f"/tickets/{tk['id']}/transfer",{"to_email":c['email']},b['token'])
time.sleep(4)
st,d=req("GET",f"/orgs/{oid}/webhooks/{whid}/deliveries",None,o['token'])
check("xfer: ticket.transferred webhook attempted (deliveries recorded)", st==200 and len(d['items'])>=1, (st,d))
# malformed promo_code
for v in [123, ["A"], {"x":1}, ""]:
    st,j=order(b,e['id'],[{"ticket_type_id":t['id'],"quantity":1}],promo=v)
    check(f"promo: malformed promo_code {v!r} -> 4xx not 500", 400<=st<500, (st,j))
st,j=req("PATCH",f"/orgs/{oid}/events/{e['id']}/promo-codes/nonexistent",{"active":False},o['token'])
check("promo: PATCH unknown id 404", st==404,(st,j))
st,p=promo(o,oid,e["id"],code="P-ONE",discount_type="percent",discount_value=50); p=p["promo_code"]
st,j=req("PATCH",f"/orgs/{oid}/events/{e['id']}/promo-codes/{p['id']}",{"ends_at":"2020-01-01T00:00:00Z"},o['token'])
check("promo: PATCH ends_at 200 (no starts_at)", st==200,(st,j))
st,p2=promo(o,oid,e["id"],code="P-TWO",discount_type="percent",discount_value=50,starts_at="2027-01-01T00:00:00Z"); p2=p2["promo_code"]
st,j=req("PATCH",f"/orgs/{oid}/events/{e['id']}/promo-codes/{p2['id']}",{"ends_at":"2026-12-31T00:00:00Z"},o['token'])
check("promo: PATCH ends_at before starts_at -> 400", st==400,(st,j))
summary()
