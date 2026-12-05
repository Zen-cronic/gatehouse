# Addendum B part 1: promo codes: fields, editing, the four invalid cases, redemptions.
# Also discounts with fee and tax, idempotency, simultaneous buyers and team scoping.
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from concurrent.futures import ThreadPoolExecutor
o=user('own'); oid=org(o); e=event(o,oid,tax=1300); eid=e['id']
st,t1=tt(o,oid,eid,price_cents=1999,fee_cents=250)
st,t3=tt(o,oid,eid,price_cents=1000,fee_cents=0)
st,t4=tt(o,oid,eid,price_cents=800,fee_cents=0)
publish(o,oid,eid)
P=f"/orgs/{oid}/events/{eid}/promo-codes"
st,p=promo(o,oid,eid,code="save-15x",discount_type="percent",discount_value=15,ticket_type_ids=[t1['id']])
p=p.get('promo_code',p) if isinstance(p,dict) else p
check("promo: create 201, code upper-cased, redemptions 0, active true", st==201 and p.get('code')=="SAVE-15X" and p.get('redemptions')==0 and p.get('active') is True and 'id' in p and 'created_at' in p, (st,p))
st,j=promo(o,oid,eid,code="Save-15X",discount_type="percent",discount_value=10)
check("promo: duplicate code (case-insensitive) 409 promo_code_taken", st==409 and j['error']['code']=='promo_code_taken', (st,j))
bad=[dict(code="abc",discount_type="percent",discount_value=5),dict(code="a"*33,discount_type="percent",discount_value=5),dict(code="ab_cd",discount_type="percent",discount_value=5),
     dict(code="OKAY1",discount_type="percent",discount_value=101),dict(code="OKAY2",discount_type="percent",discount_value=0),dict(code="OKAY3",discount_type="amount",discount_value=0),
     dict(code="OKAY4",discount_type="pct",discount_value=5),dict(code="OKAY5",discount_type="percent",discount_value=5,max_redemptions=0),
     dict(code="OKAY6",discount_type="percent",discount_value=5,starts_at="2027-01-02T00:00:00Z",ends_at="2027-01-01T00:00:00Z"),
     dict(discount_type="percent",discount_value=5),dict(code="OKAY7",discount_type="percent",discount_value=5.5)]
for b in bad:
    st,j=promo(o,oid,eid,**b); check(f"promo: invalid create 400 {json.dumps(b)[:70]}", st==400, (st,j))
e2=event(o,oid); st,tx=tt(o,oid,e2['id'])
st,j=promo(o,oid,eid,code="OTHERTT",discount_type="percent",discount_value=5,ticket_type_ids=[tx['id']])
check("promo: another event's ticket type 400", st==400, (st,j))
st,j=req("GET",P,None,o['token'])
check("promo: list paginated", st==200 and 'items' in j and 'next_cursor' in j and any(x['code']=="SAVE-15X" for x in j['items']), (st,j))
st,j=req("PATCH",P+"/"+p['id'],{"code":"NEWCODE"},o['token']); check("promo: PATCH code -> 400", st==400,(st,j))
st,j=req("PATCH",P+"/"+p['id'],{"discount_value":20},o['token']); check("promo: PATCH discount_value -> 400", st==400,(st,j))
st,j=req("PATCH",P+"/"+p['id'],{"max_redemptions":5,"ends_at":"2027-05-01T00:00:00Z"},o['token']); check("promo: PATCH max_redemptions+ends_at 200", st==200 and (j.get('promo_code',j))['max_redemptions']==5,(st,j))
# using: 15% on t1: discount floor(1999*0.15)=299; price_paid 1700, fee 250, tax 1950*.13=253.5->254 ; 2 tickets: 3998,598,500,508,4408
b=user('b')
st,j=order(b,eid,[{"ticket_type_id":t1['id'],"quantity":2},{"ticket_type_id":t3['id'],"quantity":1}],promo="save-15x")
O=j.get('order',{})
# t3 not eligible: 1000 + 0 fee, tax 130. subtotal 4998, discount 598, fees 500, tax 638, total 5538
check("promo: percent on eligible type only, fee not discounted, tax on discounted", st==201 and (O.get('subtotal_cents'),O.get('discount_cents'),O.get('fees_cents'),O.get('tax_cents'),O.get('total_cents'))==(4998,598,500,638,5538), (st,O))
st,pj=pay(b,O['id'])
tk=sorted((x['price_paid_cents'],x['fee_cents'],x['tax_cents']) for x in pj['tickets'])
check("promo: per-ticket price_paid/fee/tax", tk==[(1000,0,130),(1700,250,254),(1700,250,254)], tk)
st,j=req("GET",P,None,o['token']); pc=[x for x in j['items'] if x['id']==p['id']][0]
check("promo: one order (3 tickets) = 1 redemption", pc['redemptions']==1, pc)
st,j=order(b,eid,[{"ticket_type_id":t1['id'],"quantity":1}],promo="SAVE-15X")
check("promo: same user second use 409 promo_code_already_used (first paid)", st==409 and j['error']['code']=='promo_code_already_used', (st,j))
# refund doesn't release
st,j=req("POST",f"/orgs/{oid}/orders/{O['id']}/refunds",{"ticket_ids":[x['id'] for x in pj['tickets']]},o['token'],uuid.uuid4().hex)
# refund = (1700+254)*2 + (1000+130) = 3908+1130=5038
check("promo: refund of discounted tickets = 5038", st==201 and j['refund']['amount_cents']==5038, (st,j))
st,j=req("GET",P,None,o['token']); pc=[x for x in j['items'] if x['id']==p['id']][0]
check("promo: refund never releases redemption", pc['redemptions']==1, pc)
st,j=order(b,eid,[{"ticket_type_id":t1['id'],"quantity":1}],promo="SAVE-15X")
check("promo: after refund still already_used", st==409 and j['error']['code']=='promo_code_already_used', (st,j))
# invalid_promo_code cases
st,j=order(b,eid,[{"ticket_type_id":t1['id'],"quantity":1}],promo="NOPE-NOPE"); m1=j['error'].get('message') if st==400 else None
check("promo: unknown code 400 invalid_promo_code", st==400 and j['error']['code']=='invalid_promo_code',(st,j))
st,j=order(b,eid,[{"ticket_type_id":t3['id'],"quantity":1}],promo="SAVE-15X"); m2=j['error'].get('message')
check("promo: code not applying to any type 400 invalid_promo_code", st==400 and j['error']['code']=='invalid_promo_code',(st,j))
st,pi=promo(o,oid,eid,code="INACT",discount_type="amount",discount_value=100); pi=pi.get('promo_code',pi)
req("PATCH",P+"/"+pi['id'],{"active":False},o['token'])
c=user('c')
st,j=order(c,eid,[{"ticket_type_id":t3['id'],"quantity":1}],promo="INACT"); m3=j['error'].get('message')
check("promo: inactive 400 invalid_promo_code", st==400 and j['error']['code']=='invalid_promo_code',(st,j))
st,pf=promo(o,oid,eid,code="FUTURE",discount_type="amount",discount_value=100,starts_at="2027-01-01T00:00:00Z")
st,j=order(c,eid,[{"ticket_type_id":t3['id'],"quantity":1}],promo="FUTURE"); m4=j['error'].get('message')
check("promo: before window 400 invalid_promo_code", st==400 and j['error']['code']=='invalid_promo_code',(st,j))
st,pp=promo(o,oid,eid,code="PAST1",discount_type="amount",discount_value=100,starts_at="2026-01-01T00:00:00Z",ends_at="2026-02-01T00:00:00Z")
st,j=order(c,eid,[{"ticket_type_id":t3['id'],"quantity":1}],promo="PAST1")
check("promo: after window 400 invalid_promo_code", st==400 and j['error']['code']=='invalid_promo_code',(st,j))
check("promo: all invalid cases same message", len({m1,m2,m3,m4})==1, [m1,m2,m3,m4])
st,j=order(c,e2['id'] if False else eid,[{"ticket_type_id":t3['id'],"quantity":1}],promo="SAVE-15X")
# amount discount: min(5000,1000)=1000 -> free
st,pa=promo(o,oid,eid,code="BIG-AMT",discount_type="amount",discount_value=5000,ticket_type_ids=[t3['id']])
st,j=order(c,eid,[{"ticket_type_id":t3['id'],"quantity":1}],promo="big-amt")
check("promo: amount capped at price -> total 0 -> paid free", st==201 and j['order']['discount_cents']==1000 and j['order']['total_cents']==0 and j['order']['status']=='paid', (st,j))
# amount discount with fee: t1 amount 500: price_paid 1499 fee 250 tax 1749*.13=227.37->227 total 1976
st,pa2=promo(o,oid,eid,code="AMT-500",discount_type="amount",discount_value=500)
d=user('d')
st,j=order(d,eid,[{"ticket_type_id":t1['id'],"quantity":1},{"ticket_type_id":t4['id'],"quantity":1}],promo="AMT-500")
# t4 800-500=300 tax 39 ; total = 1499+250+227 + 300+39 = 2315 ; subtotal 2799 discount 1000 fees 250 tax 266
check("promo: amount per-ticket, all types (empty list)", st==201 and (j['order']['subtotal_cents'],j['order']['discount_cents'],j['order']['fees_cents'],j['order']['tax_cents'],j['order']['total_cents'])==(2799,1000,250,266,2315), (st,j))
# cancel releases
ocan=j['order']['id']
st,j=req("GET",P,None,o['token']); r_before=[x for x in j['items'] if x['code']=='AMT-500'][0]['redemptions']
st,j=order(d,eid,[{"ticket_type_id":t4['id'],"quantity":1}],promo="AMT-500")
check("promo: already_used while first order pending", st==409 and j['error']['code']=='promo_code_already_used',(st,j))
req("POST",f"/orders/{ocan}/cancel",None,d['token'])
st,j=req("GET",P,None,o['token']); r_after=[x for x in j['items'] if x['code']=='AMT-500'][0]['redemptions']
check("promo: cancel releases redemption (count -1)", r_before==1 and r_after==0, (r_before,r_after))
st,j=order(d,eid,[{"ticket_type_id":t4['id'],"quantity":1}],promo="AMT-500")
check("promo: can reuse after cancel", st==201, (st,j))
# exhausted + max below used
st,pm=promo(o,oid,eid,code="ONLY-2",discount_type="percent",discount_value=10,max_redemptions=2); pm=pm.get('promo_code',pm)
us=[user('x') for _ in range(8)]
with ThreadPoolExecutor(8) as ex:
    res=list(ex.map(lambda u: order(u,eid,[{"ticket_type_id":t4['id'],"quantity":1}],promo="ONLY-2"), us))
codes=[(s, (j.get('error') or {}).get('code')) for s,j in res]
check("promo: concurrent 8 orders, max 2 -> exactly 2 created, rest 409 promo_code_exhausted", sum(1 for s,_ in codes if s==201)==2 and all(c=='promo_code_exhausted' for s,c in codes if s!=201), codes)
st,j=req("PATCH",P+"/"+pm['id'],{"max_redemptions":1},o['token'])
check("promo: lower max below redemptions 409 max_redemptions_below_used", st==409 and j['error']['code']=='max_redemptions_below_used',(st,j))
# same user concurrent
u=user('same')
with ThreadPoolExecutor(8) as ex:
    res=list(ex.map(lambda i: order(u,eid,[{"ticket_type_id":t4['id'],"quantity":1}],promo="AMT-500"), range(8)))
codes=[(s,(j.get('error') or {}).get('code')) for s,j in res]
check("promo: same user 8 concurrent -> 1 created, rest already_used", sum(1 for s,_ in codes if s==201)==1 and all(c=='promo_code_already_used' for s,c in codes if s!=201), codes)
# idempotency
u=user('idem'); k=uuid.uuid4().hex
st1,j1=order(u,eid,[{"ticket_type_id":t4['id'],"quantity":1}],promo="AMT-500",idem=k)
st2,j2=order(u,eid,[{"ticket_type_id":t4['id'],"quantity":1}],promo="AMT-500",idem=k)
check("promo: replay same key+code returns same order", st1==201 and st2==201 and j1['order']['id']==j2['order']['id'], (st2,j2))
st3,j3=order(u,eid,[{"ticket_type_id":t4['id'],"quantity":1}],promo="ONLY-2",idem=k)
check("promo: same key different code 409 idempotency_conflict", st3==409 and j3['error']['code']=='idempotency_conflict',(st3,j3))
st4,j4=order(u,eid,[{"ticket_type_id":t4['id'],"quantity":1}],idem=k)
check("promo: same key, code dropped 409 idempotency_conflict", st4==409 and j4['error']['code']=='idempotency_conflict',(st4,j4))
u2=user('idem2'); k2=uuid.uuid4().hex
order(u2,eid,[{"ticket_type_id":t4['id'],"quantity":1}],idem=k2)
st5,j5=order(u2,eid,[{"ticket_type_id":t4['id'],"quantity":1}],promo="AMT-500",idem=k2)
check("promo: same key, code added where none 409 idempotency_conflict", st5==409 and j5['error']['code']=='idempotency_conflict',(st5,j5))
st,j=req("GET",P,None,o['token'])
# AMT-500 redemptions: d (1, pending), same (1), idem (1) =3
check("promo: replay didn't count extra redemption (AMT-500 == 3)", [x for x in j['items'] if x['code']=='AMT-500'][0]['redemptions']==3, j['items'])
# staff permission & attendee
s=user('staff'); req("POST",f"/orgs/{oid}/members",{"email":s['email'],"role":"staff"},o['token'])
st,j=promo(s,oid,eid,code="STAFF-1",discount_type="percent",discount_value=5); check("promo: staff can create", st==201,(st,j))
st,j=req("GET",P,None,b['token']); check("promo: non-member 404 on list", st==404,(st,j))
# team: staff in team not covering event -> 404
st,tm=req("POST",f"/orgs/{oid}/teams",{"name":"A"},o['token']); tmid=(tm.get('team') or tm)['id']
st,tm2=req("POST",f"/orgs/{oid}/teams",{"name":"B"},o['token']); tm2id=(tm2.get('team') or tm2)['id']
req("POST",f"/orgs/{oid}/teams/{tmid}/members",{"user_id":s['id'],"role":"member"},o['token'])
eT=event(o,oid,extra={"team_id":tm2id}); st,tt_=tt(o,oid,eT['id'])
st,j=promo(s,oid,eT['id'],code="TEAMX",discount_type="percent",discount_value=5); check("promo: team staff on uncovered event 404", st==404,(st,j))
st,j=req("GET",f"/orgs/{oid}/events/{eT['id']}/promo-codes",None,s['token']); check("promo: team staff list uncovered event 404", st==404,(st,j))
summary()
