# Shared helpers for the Addendum B acceptance run: requests, checks and setup.
# Reads the API address from BASE_URL (default http://localhost:8080) and keeps no credentials.
import json, os, tempfile, urllib.request, uuid, sys
TMP=tempfile.mkdtemp(prefix="accept-b-")
BASE=os.environ.get("BASE_URL","http://localhost:8080").rstrip("/")+"/api"
RESULTS=[]
def req(method, path, body=None, token=None, idem=None, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(BASE+path, data=data, method=method)
    if data is not None: r.add_header("Content-Type","application/json")
    if token: r.add_header("Authorization","Bearer "+token)
    if idem: r.add_header("Idempotency-Key", idem)
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            b=resp.read(); st=resp.status
    except urllib.error.HTTPError as e:
        b=e.read(); st=e.code
    if raw: return st, b.decode()
    try: j=json.loads(b) if b else None
    except Exception: j=b.decode()
    return st, j
def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ")+name+("" if cond else "  :: "+str(detail)[:600]), flush=True)
def user(prefix="u"):
    email=f"{prefix}-{uuid.uuid4().hex[:8]}@example.com"
    st,j=req("POST","/auth/register",{"email":email,"password":"correct-horse-1","name":prefix})
    assert st==201,(st,j)
    return {"email":email,"token":j["token"],"id":j["user"]["id"]}
def org(owner):
    st,j=req("POST","/orgs",{"name":"o","slug":"o-"+uuid.uuid4().hex[:10]},owner["token"]); assert st==201,(st,j)
    return j["org"]["id"] if "org" in j else j["id"]
def event(owner, oid, tax=None, extra=None, start="2027-06-10T10:00", end="2027-06-10T18:00"):
    b={"title":"E","description":"d","timezone":"America/Toronto","starts_at_local":start,"ends_at_local":end}
    if tax is not None: b["tax_rate_bps"]=tax
    if extra: b.update(extra)
    st,j=req("POST",f"/orgs/{oid}/events",b,owner["token"]); assert st==201,(st,j)
    return (j.get("event") or j)
def tt(owner,oid,eid,**kw):
    b={"name":"T"+uuid.uuid4().hex[:4],"price_cents":1000,"quantity":100}
    b.update(kw)
    st,j=req("POST",f"/orgs/{oid}/events/{eid}/ticket-types",b,owner["token"])
    return st,(j.get("ticket_type") if isinstance(j,dict) and "ticket_type" in j else j)
def publish(owner,oid,eid):
    st,j=req("POST",f"/orgs/{oid}/events/{eid}/publish",None,owner["token"]); assert st==200,(st,j)
def order(u,eid,items,promo=None,idem=None,**extra):
    b={"items":items}
    if promo is not None: b["promo_code"]=promo
    b.update(extra)
    return req("POST",f"/events/{eid}/orders",b,u["token"],idem or uuid.uuid4().hex)
def pay(u,oid_):
    return req("POST",f"/orders/{oid_}/pay",{"card_number":"4242424242424242"},u["token"])
def promo(owner,oid,eid,**kw):
    return req("POST",f"/orgs/{oid}/events/{eid}/promo-codes",kw,owner["token"])
def summary():
    p=sum(1 for r in RESULTS if r[1]); print(f"\n{p}/{len(RESULTS)} passed"); 
    for r in RESULTS:
        if not r[1]: print("  FAIL",r[0],str(r[2])[:300])
