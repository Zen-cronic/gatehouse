# Addendum B part 2: fees and tax: field rules, per-ticket amounts, rounding, order totals.
# Also refunds without the fee, cancel with it, the ledger summary and CSV-imported tickets.
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
o=user('own'); oid=org(o); e=event(o,oid,tax=1300); eid=e['id']
check("fees: event create returns tax_rate_bps", e.get('tax_rate_bps')==1300, e)
# defaults
e0=event(o,oid); check("fees: tax_rate_bps default 0", e0.get('tax_rate_bps')==0, e0)
st,t0=tt(o,oid,e0['id']); check("fees: fee_cents default 0", st==201 and t0.get('fee_cents')==0, t0)
# validation
for v,ok in [(-1,False),(2501,False),(2500,True),("13",False),(1.5,False)]:
    st,j=req("PATCH",f"/orgs/{oid}/events/{e0['id']}",{"tax_rate_bps":v},o['token'])
    check(f"fees: tax_rate_bps={v!r} -> {'200' if ok else '400'}", (st==200) if ok else (st==400 and j['error']['code']=='validation_error'), (st,j))
for v,ok in [(-1,False),(100000001,False),(100000000,True),(0,True),("5",False)]:
    st,j=tt(o,oid,e0['id'],fee_cents=v)
    check(f"fees: fee_cents={v!r} on create -> {'201' if ok else '400'}", (st==201) if ok else (st==400), (st,j))
st,j=req("PATCH",f"/orgs/{oid}/events/{e0['id']}/ticket-types/{t0['id']}",{"fee_cents":77},o['token'])
check("fees: fee_cents settable via PATCH", st==200 and (j.get('ticket_type') or j).get('fee_cents')==77, (st,j))
st,t1=tt(o,oid,eid,price_cents=1999,fee_cents=250)
st,tfree=tt(o,oid,eid,price_cents=0,fee_cents=100)
st,tzero=tt(o,oid,eid,price_cents=0,fee_cents=0)
st,t5=tt(o,oid,eid,price_cents=5,fee_cents=0)  # 5*1300/10000=0.65 -> 1
publish(o,oid,eid)
st,pub=req("GET",f"/events/{eid}")
check("fees: public event has tax_rate_bps", pub['event'].get('tax_rate_bps')==1300, pub['event'])
check("fees: public ticket types include fee_cents", all('fee_cents' in x for x in pub['ticket_types']), pub['ticket_types'])
b=user('buy')
# order 2 x t1: per ticket 1999+250 -> tax 2249*0.13=292.37->292. totals 3998,0,500,584,5082
st,j=order(b,eid,[{"ticket_type_id":t1['id'],"quantity":2}])
O=j['order']
check("fees: order totals 2x(1999+250fee)@13%", (O['subtotal_cents'],O['discount_cents'],O['fees_cents'],O['tax_cents'],O['total_cents'])==(3998,0,500,584,5082), O)
st,j=pay(b,O['id']); T=j['tickets']
check("fees: per-ticket stored amounts", all((x['price_paid_cents'],x['fee_cents'],x['tax_cents'])==(1999,250,292) for x in T) and len(T)==2, T)
# price 0 fee 100 -> tax 13, total 113 -> pending, not free
st,j=order(b,eid,[{"ticket_type_id":tfree['id'],"quantity":1}])
check("fees: price 0 + fee 100 is not free (pending, total 113)", st==201 and j['order']['status']=='pending' and j['order']['total_cents']==113 and j['order']['tax_cents']==13, j)
ofree_fee=j['order']['id']
st,j=order(b,eid,[{"ticket_type_id":tzero['id'],"quantity":1}])
check("fees: price 0 fee 0 is free (paid at once)", st==201 and j['order']['status']=='paid' and j['order']['total_cents']==0, j)
# rounding: 5 cents -> 0.65 -> 1 ; 0.5 case: price 50? 50*1300/10000=6.5 -> 7
st,t50=None,None
st,j=order(b,eid,[{"ticket_type_id":t5['id'],"quantity":3}])
check("fees: tax rounds 0.65 up to 1 per ticket (3 tickets -> 3)", j['order']['tax_cents']==3 and j['order']['total_cents']==18, j['order'])
# halves: need price+fee such that x*1300/10000 = n.5 -> x*13 ends in 50 mod 100 -> x=50 -> 6.5
st,t50=tt(o,oid,eid,price_cents=40,fee_cents=10)
st,j=order(b,eid,[{"ticket_type_id":t50['id'],"quantity":1}])
check("fees: tax half (6.5) rounds up to 7", j['order']['tax_cents']==7 and j['order']['total_cents']==57, j['order'])
# price change does not alter existing order
oid_t1=O['id']
req("PATCH",f"/orgs/{oid}/events/{eid}/ticket-types/{t1['id']}",{"price_cents":3000,"fee_cents":999},o['token'])
req("PATCH",f"/orgs/{oid}/events/{eid}",{"tax_rate_bps":500},o['token'])
st,j=req("GET",f"/orders/{oid_t1}",None,b['token'])
check("fees: later price/fee/tax change doesn't alter order or tickets", j['order']['total_cents']==5082 and all((x['price_paid_cents'],x['fee_cents'],x['tax_cents'])==(1999,250,292) for x in j['tickets']), j)
st,j=req("GET",f"/orders/{ofree_fee}",None,b['token'])
check("fees: pending order unchanged after rate change", j['order']['total_cents']==113, j['order'])
# new order uses new values: 3000+999=3999*5%=199.95->200
st,j=order(b,eid,[{"ticket_type_id":t1['id'],"quantity":1}])
check("fees: new order uses new price/fee/tax", (j['order']['subtotal_cents'],j['order']['fees_cents'],j['order']['tax_cents'],j['order']['total_cents'])==(3000,999,200,4199), j['order'])
req("POST",f"/orders/{j['order']['id']}/cancel",None,b['token'])
# refund one ticket: 1999+292=2291
st,j=req("POST",f"/orgs/{oid}/orders/{oid_t1}/refunds",{"ticket_ids":[T[0]['id']]},o['token'],uuid.uuid4().hex)
check("fees: refund amount = price_paid + tax (2291), fee kept", st==201 and j['refund']['amount_cents']==2291, (st,j))
st,j=req("GET",f"/orders/{oid_t1}",None,b['token'])
vt=[x for x in j['tickets'] if x['id']==T[0]['id']][0]
check("fees: void ticket records refunded_cents 2291", vt['status']=='void' and vt['refunded_cents']==2291, vt)
st,L=req("GET",f"/orgs/{oid}/ledger",None,o['token'])
S=L['summary']
# payments: 5082 (order1) only paid (others pending/free). gross 5082, refunded 2291, net 2791, fees 500, tax 584-292=292
check("fees: ledger payment entry = order total 5082", any(x['type']=='payment' and x['amount_cents']==5082 for x in L['items']), L['items'])
check("fees: ledger summary gross/refunded/net/fees/tax", (S.get('gross_cents'),S.get('refunded_cents'),S.get('net_cents'),S.get('fees_cents'),S.get('tax_cents'))==(5082,2291,2791,500,292), S)
# pay the 113 order, then cancel event: everything paid refunded incl fees
st,j=pay(b,ofree_fee); check("fees: pay 113 order", st==200, j)
st,j=req("POST",f"/orgs/{oid}/events/{eid}/cancel",None,o['token'])
check("fees: cancel event 200", st==200, j)
st,L=req("GET",f"/orgs/{oid}/ledger",None,o['token']); S=L['summary']
# remaining ticket T[1]: 1999+250+292=2541; free-fee ticket: 0+100+13=113; t5 order pending -> cancelled; t50 pending -> cancelled
# gross=5082+113=5195, refunded=2291+2541+113=4945, net=250, fees: 500+100 charged, refunded 250+100 -> 250, tax: 584+13 - (292+292+13)=0
check("fees: after cancel, summary", (S.get('gross_cents'),S.get('refunded_cents'),S.get('net_cents'),S.get('fees_cents'),S.get('tax_cents'))==(5195,4945,250,250,0), S)
st,j=req("GET",f"/orders/{oid_t1}",None,b['token'])
vt=[x for x in j['tickets'] if x['id']==T[1]['id']][0]
check("fees: cancel refund includes fee (refunded_cents 2541)", vt['refunded_cents']==2541, vt)
refs=[x for x in L['items'] if x['type']=='refund']
check("fees: cancel ledger refund entries 2541 and 113", sorted(x['amount_cents'] for x in refs)==[113,2291,2541], refs)
# CSV import tickets cost nothing
e2=event(o,oid,tax=1300); st,tc=tt(o,oid,e2['id'],name="GA",price_cents=500,fee_cents=50)
import subprocess
csv="email,name,ticket_type\nimp@example.com,Imp,GA\n"
open(os.path.join(TMP,'imp.csv'),'w').write(csv)
out=subprocess.run(["curl","-s","-H","Authorization: Bearer "+o['token'],"-F","file=@"+os.path.join(TMP,'imp.csv')+";type=text/csv",f"{BASE}/orgs/{oid}/events/{e2['id']}/attendees/import"],capture_output=True,text=True).stdout
st,att=req("GET",f"/orgs/{oid}/events/{e2['id']}/attendees",None,o['token'])
it=att['items'][0] if att.get('items') else {}
check("fees: CSV import ticket costs 0 (price/fee/tax)", (it.get('price_paid_cents'),it.get('fee_cents'),it.get('tax_cents'))==(0,0,0), (out,it))
summary()
