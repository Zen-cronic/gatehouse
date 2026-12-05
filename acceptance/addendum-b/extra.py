# Addendum B: transfer_closed (draft, started), promo with fee and tax, waitlist without a code.
# Also a team lead's refunds and ledger summary with fees and tax.
import os, sys, subprocess; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
o=user('own'); oid=org(o)
b=user('b'); c=user('c'); w=user('w')
def imp(eid, email, ttname):
    open(os.path.join(TMP,'imp2.csv'),'w').write(f"email,name,ticket_type\n{email},B,{ttname}\n")
    return subprocess.run(["curl","-s","-H","Authorization: Bearer "+o['token'],"-F","file=@"+os.path.join(TMP,'imp2.csv')+";type=text/csv",f"{BASE}/orgs/{oid}/events/{eid}/attendees/import"],capture_output=True,text=True).stdout
# draft event -> transfer_closed
ed=event(o,oid); st,td=tt(o,oid,ed['id'],name="GA"); r=imp(ed['id'],b['email'],"GA")
st,j=req("GET","/me/tickets",None,b['token']); tdr=[x for x in j['items'] if x['event_id']==ed['id']]
if tdr:
    st,j=req("POST",f"/tickets/{tdr[0]['id']}/transfer",{"to_email":c['email']},b['token'])
    check("xfer: draft event -> 409 transfer_closed", st==409 and j['error']['code']=='transfer_closed',(st,j))
else: check("xfer: draft event setup (import)", False, r)
# started event
ep=event(o,oid,start="2026-01-10T10:00",end="2027-12-10T18:00")
st,tp=tt(o,oid,ep['id'],name="GA"); publish(o,oid,ep['id']); r=imp(ep['id'],b['email'],"GA")
st,j=req("GET","/me/tickets",None,b['token']); tpr=[x for x in j['items'] if x['event_id']==ep['id']]
if tpr:
    st,j=req("POST",f"/tickets/{tpr[0]['id']}/transfer",{"to_email":c['email']},b['token'])
    check("xfer: started event -> 409 transfer_closed", st==409 and j['error']['code']=='transfer_closed',(st,j))
else: check("xfer: started event setup (import)", False, r)
# webhook type accepted
st,j=req("POST",f"/orgs/{oid}/webhooks",{"url":"https://example.com/hook","events":["ticket.transferred"]},o['token'])
check("xfer: webhook accepts ticket.transferred type", st==201,(st,j))
# waitlist promotion never uses promo; promo released on cancel
e=event(o,oid,tax=1300); eid=e['id']
st,t=tt(o,oid,eid,price_cents=1999,fee_cents=250,quantity=1); publish(o,oid,eid)
st,p=promo(o,oid,eid,code="WAIT-10",discount_type="percent",discount_value=10)
st,j=order(b,eid,[{"ticket_type_id":t['id'],"quantity":1}],promo="WAIT-10"); ob=j['order']
# 10%: floor(199.9)=199 -> 1800+250=2050*.13=266.5->267 total 2317
check("combo: 10% promo + fee + tax total 2317", ob['total_cents']==2317 and ob['discount_cents']==199 and ob['tax_cents']==267, ob)
st,j=req("POST",f"/events/{eid}/ticket-types/{t['id']}/waitlist",None,w['token']); check("combo: join waitlist", st==201,(st,j))
req("POST",f"/orders/{ob['id']}/cancel",None,b['token'])
st,j=req("GET","/me/orders",None,w['token'])
wo=[x for x in j['items'] if x['event_id']==eid]
check("combo: waitlist promotion order has no promo: 1999+250+292=2541, discount 0", wo and wo[0]['total_cents']==2541 and wo[0]['discount_cents']==0 and wo[0]['status']=='pending', wo)
st,j=req("GET",f"/orgs/{oid}/events/{eid}/promo-codes",None,o['token'])
check("combo: cancel released redemption (0)", j['items'][0]['redemptions']==0, j['items'])
# team lead view of amounts
L=user('lead'); s2=user('s2')
req("POST",f"/orgs/{oid}/members",{"email":L['email'],"role":"staff"},o['token'])
st,tm=req("POST",f"/orgs/{oid}/teams",{"name":"T"},o['token']); tid=(tm.get('team') or tm)['id']
req("POST",f"/orgs/{oid}/teams/{tid}/members",{"user_id":L['id'],"role":"lead"},o['token'])
eL=event(o,oid,tax=800,extra={"team_id":tid}); st,tl=tt(o,oid,eL['id'],price_cents=1250,fee_cents=125); publish(o,oid,eL['id'])
eO=event(o,oid,tax=1300); st,to_=tt(o,oid,eO['id'],price_cents=5000,fee_cents=500); publish(o,oid,eO['id'])
st,pl=promo(L,oid,eL['id'],code="LEAD-AMT",discount_type="amount",discount_value=250)
check("lead: lead can create promo on led event", st==201,(st,pl))
st,j=promo(L,oid,eO['id'],code="LEADX",discount_type="amount",discount_value=250)
check("lead: lead promo on other-team? (no-team event is covered) ", st in (201,404),(st,j))
st,j=order(c,eL['id'],[{"ticket_type_id":tl['id'],"quantity":3}],promo="LEAD-AMT"); oc=j['order']
# per ticket: 1000 + 125 = 1125 *0.08 = 90 ; 3 tickets: subtotal 3750 discount 750 fees 375 tax 270 total 3645
check("lead: order amounts 3x(1250-250 +125 fee)@8% = 3645", (oc['subtotal_cents'],oc['discount_cents'],oc['fees_cents'],oc['tax_cents'],oc['total_cents'])==(3750,750,375,270,3645), oc)
st,pj=pay(c,oc['id'])
st,j=order(c,eO['id'],[{"ticket_type_id":to_['id'],"quantity":1}]); st,pj2=pay(c,j['order']['id'])
st,j=req("POST",f"/orgs/{oid}/orders/{oc['id']}/refunds",{"ticket_ids":[pj['tickets'][0]['id']]},L['token'],uuid.uuid4().hex)
check("lead: lead refunds led-event ticket, amount 1000+90=1090", st==201 and j['refund']['amount_cents']==1090,(st,j))
st,Lg=req("GET",f"/orgs/{oid}/ledger",None,L['token']); S=Lg['summary']
# lead only: gross 3645 refunded 1090 net 2555 fees 375 tax 270-90=180
check("lead: lead ledger summary limited to led event incl fees/tax", (S['gross_cents'],S['refunded_cents'],S['net_cents'],S.get('fees_cents'),S.get('tax_cents'))==(3645,1090,2555,375,180), S)
check("lead: lead ledger items only led event", sorted(x['amount_cents'] for x in Lg['items'])==[1090,3645], Lg['items'])
st,Og=req("GET",f"/orgs/{oid}/ledger",None,o['token']); S=Og['summary']
# owner: + eO 5000+500=5500*.13=715 -> 6215; gross 3645+6215=9860 refunded 1090 net 8770 fees 875 tax 180+715=895
check("lead: owner ledger full org", (S['gross_cents'],S['refunded_cents'],S['net_cents'],S.get('fees_cents'),S.get('tax_cents'))==(9860,1090,8770,875,895), S)
st,j=req("POST",f"/orgs/{oid}/orders/{pj2['order']['id']}/refunds",{"ticket_ids":[pj2['tickets'][0]['id']]},L['token'],uuid.uuid4().hex)
check("lead: lead can't refund non-led event (403/404)", st in (403,404),(st,j))
summary()
