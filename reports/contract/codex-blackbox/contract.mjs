// Node 24. Each check owns a fresh fixture. Registration performs no I/O.
import { strict as assert } from 'node:assert';

const checks = [];
function check(area, section, quote, run) {
  checks.push({ area, name: section + ' “' + quote + '”', run });
}
const uid = () => crypto.randomUUID();
const freshEmail = () => 'guest-' + uid() + '@example.test';
const future = new Date().getUTCFullYear() + 3;
const eventInput = () => ({
  title: 'Lantern Assembly', description: 'A gathering of imaginary lantern makers',
  timezone: 'America/Toronto', starts_at_local: future + '-06-12T10:00',
  ends_at_local: future + '-06-12T14:00',
});
const typeInput = { name: 'Gallery', price_cents: 425, quantity: 30 };
const pathId = encodeURIComponent;
const card = { card_number: '4242424242424242' };
const keyHeader = key => key === undefined ? {} : { 'Idempotency-Key': key };
const eq = (actual, expected, label) => assert.deepEqual(actual, expected, label);
function expect(actual, predicate, expected, label) {
  if (!predicate) throw new assert.AssertionError({ actual, expected, message: label });
}
function obj(x, label = 'object') { expect(x, x !== null && typeof x === 'object' && !Array.isArray(x), 'object', label); }
function arr(x, label = 'items') { expect(x, Array.isArray(x), 'array', label); return x; }
function str(x, label) { expect(x, typeof x === 'string' && x.length > 0, 'nonempty string', label); }
function integer(x, label, min = 0, max = Infinity) {
  expect(x, Number.isSafeInteger(x) && x >= min && x <= max, 'integer in [' + min + ', ' + max + ']', label);
}
function one(x, values, label) { expect(x, values.includes(x), values, label); }
function utc(x, label) {
  str(x, label);
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?Z$/.exec(x);
  const ms = Date.parse(x);
  expect(x, match && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === match[1], 'UTC ISO 8601 timestamp ending in Z', label);
}
function local(x, label) {
  str(x, label);
  expect(x, /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/.test(x), 'ISO wall time without offset', label);
}
function email(x) { str(x, 'email'); expect(x, /^[^@\s]+@[^@\s]+$/.test(x), 'email address', 'email'); }
function fields(x, wanted) { for (const [k, v] of Object.entries(wanted)) eq(x[k], v, k); }
function user(x) {
  obj(x, 'user'); str(x.id, 'user.id'); str(x.name, 'user.name'); email(x.email);
  for (const key of Object.keys(x)) {
    const sensitive = /^(?:password(?:[_-]?(?:hash|digest))?|(?:access[_-]?|refresh[_-]?)?token|hash)$/i.test(key);
    expect(key, !sensitive, 'public user field', 'user privacy');
  }
}
function org(x) {
  obj(x, 'org'); str(x.id, 'org.id'); str(x.name, 'org.name');
  expect(x.slug, typeof x.slug === 'string' && /^[a-z0-9-]{3,40}$/.test(x.slug), '3–40 lowercase slug characters', 'org.slug');
}
function member(x, roles = ['owner', 'staff']) { obj(x); user(x.user); one(x.role, roles, 'role'); }
function event(x) {
  obj(x, 'event'); str(x.id, 'event.id'); str(x.title, 'title');
  eq(typeof x.description, 'string', 'description'); str(x.timezone, 'timezone');
  // Intl accepts IANA zone names and aliases.
  try { new Intl.DateTimeFormat('en', { timeZone: x.timezone }); }
  catch { expect(x.timezone, false, 'IANA time zone', 'timezone'); }
  local(x.starts_at_local, 'starts_at_local'); local(x.ends_at_local, 'ends_at_local');
  utc(x.starts_at, 'starts_at'); utc(x.ends_at, 'ends_at');
  expect(x.ends_at, Date.parse(x.ends_at) > Date.parse(x.starts_at), 'after ' + x.starts_at, 'ends_at');
  one(x.status, ['draft', 'published', 'cancelled'], 'event.status');
  if (x.cover_url !== null) {
    str(x.cover_url, 'cover_url');
    expect(x.cover_url, URL.canParse(x.cover_url,base()) && !/\s/.test(x.cover_url),'URL reference','cover_url');
  }
  if (x.team_id !== null) str(x.team_id, 'team_id');
  integer(x.tax_rate_bps, 'tax_rate_bps', 0, 2500);
}
function tt(x) {
  obj(x, 'ticket_type'); str(x.id, 'ticket_type.id'); str(x.name, 'name');
  integer(x.price_cents, 'price_cents', 0, 1e8); integer(x.fee_cents, 'fee_cents', 0, 1e8);
  integer(x.quantity, 'quantity', 1, 1e6); integer(x.max_per_order, 'max_per_order', 1, 1000);
  integer(x.remaining, 'remaining', 0, x.quantity); eq(typeof x.seated, 'boolean', 'seated');
  for (const k of ['sales_start', 'sales_end']) if (x[k] != null) utc(x[k], k);
}
function ticket(x, code = 'optional') {
  obj(x, 'ticket'); str(x.id, 'ticket.id'); email(x.holder_email);
  one(x.status, ['valid', 'checked_in', 'void'], 'ticket.status');
  if (code === 'required' || 'code' in x) str(x.code, 'ticket.code');
  if (code === 'hidden') eq('code' in x, false, 'code redaction');
  for (const k of ['price_paid_cents', 'fee_cents', 'tax_cents']) integer(x[k], k);
  integer(x.transfer_count, 'transfer_count', 0, 3);
  if (x.seat !== null) expect(x.seat, typeof x.seat === 'string' && /^[a-z0-9-]{1,10}$/i.test(x.seat), 'seat label or null', 'seat');
  if (x.status === 'void') integer(x.refunded_cents, 'refunded_cents');
  if (x.status === 'checked_in' || x.checked_in_at != null) utc(x.checked_in_at, 'checked_in_at');
}
function order(x) {
  obj(x, 'order'); str(x.id, 'order.id');
  one(x.status, ['pending', 'paid', 'cancelled', 'expired', 'partially_refunded', 'refunded'], 'order.status');
  arr(x.items, 'order.items').forEach(item => {
    obj(item);
    if ('ticket_type_id' in item) str(item.ticket_type_id, 'item.ticket_type_id');
    if ('quantity' in item) integer(item.quantity, 'item.quantity', 1);
    if ('seats' in item && item.seats !== null) arr(item.seats,'item.seats').forEach(v => str(v,'item.seat'));
  });
  for (const k of ['subtotal_cents', 'discount_cents', 'fees_cents', 'tax_cents', 'total_cents']) integer(x[k], k);
  eq(x.total_cents, x.subtotal_cents - x.discount_cents + x.fees_cents + x.tax_cents, 'order total');
  if (x.status === 'pending' || x.expires_at != null) utc(x.expires_at, 'expires_at');
  if (x.card_last4 != null) expect(x.card_last4, typeof x.card_last4 === 'string' && /^\d{4}$/.test(x.card_last4), 'four digits', 'card_last4');
  if (x.tickets !== undefined) arr(x.tickets, 'order.tickets').forEach(t => ticket(t));
}
function team(x) {
  obj(x, 'team'); str(x.id, 'team.id'); str(x.name, 'team.name');
  if (x.parent_team_id !== null) str(x.parent_team_id, 'parent_team_id');
}
function promo(x) {
  obj(x, 'promo_code'); str(x.id, 'promo_code.id'); utc(x.created_at, 'created_at');
  expect(x.code, typeof x.code === 'string' && /^[A-Z0-9-]{4,32}$/.test(x.code), 'uppercase promo code', 'code');
  one(x.discount_type, ['percent', 'amount'], 'discount_type');
  integer(x.discount_value, 'discount_value', 1, x.discount_type === 'percent' ? 100 : Infinity);
  if (x.max_redemptions != null) integer(x.max_redemptions, 'max_redemptions', 1);
  if (x.ticket_type_ids != null) arr(x.ticket_type_ids).forEach(id => str(id, 'ticket_type_id'));
  for (const k of ['starts_at', 'ends_at']) if (x[k] != null) utc(x[k], k);
  eq(typeof x.active, 'boolean', 'active'); integer(x.redemptions, 'redemptions');
}
const webhookEvents = ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled', 'ticket.transferred'];
function webhook(x) {
  obj(x); str(x.id, 'webhook.id'); str(x.url, 'webhook.url');
  arr(x.events).forEach(e => one(e, webhookEvents, 'webhook event'));
}
function ledger(x) {
  page(x, entry => {
    obj(entry); one(entry.type, ['payment', 'refund'], 'entry.type');
    integer(entry.amount_cents, 'amount_cents'); utc(entry.created_at, 'created_at');
  });
  obj(x.summary);
  for (const k of ['gross_cents', 'refunded_cents', 'net_cents', 'fees_cents', 'tax_cents']) integer(x.summary[k], k);
  eq(x.summary.net_cents, x.summary.gross_cents - x.summary.refunded_cents, 'net_cents');
}
function page(x, each = () => {}) {
  obj(x); arr(x.items).forEach(item => each(item));
  if (x.next_cursor !== null) str(x.next_cursor, 'next_cursor');
  return x.items;
}
function base() {
  str(process.env.BASE_URL, 'BASE_URL');
  const u = new URL(process.env.BASE_URL);
  u.pathname = u.pathname.replace(/\/+$/, '').replace(/\/api$/, '') + '/api/';
  return u;
}
// Checks run serially. The shared semaphore also bounds all concurrent race requests.
let active = 0;
const waiting = [];
async function request(method, path, who, body, headers = {}) {
  if (active >= 10) await new Promise(resolve => waiting.push(resolve));
  else active++;
  try {
    const h = new Headers(headers);
    if (who) h.set('Authorization', 'Bearer ' + who.token);
    if (body !== undefined && !(body instanceof FormData)) {
      h.set('Content-Type', 'application/json'); body = JSON.stringify(body);
    }
    const route = new URL(path.replace(/^\//, ''), base());
    const res = await fetch(route, { method, headers: h, body, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    return { status: res.status, media: (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase(),
      bytes: new Uint8Array(await res.arrayBuffer()), context: method + ' ' + route.pathname };
  } finally {
    const next = waiting.shift();
    if (next) next(); else active--;
  }
}
const decode = r => new TextDecoder().decode(r.bytes);
// Apply cross-cutting wire rules to nested and optional fields on every route.
// Domain-model relationships have no universal key spelling in the spec.
function wire(x) {
  if (Array.isArray(x)) { x.forEach(wire); return; }
  if (!x || typeof x !== 'object') return;
  for (const [k,v] of Object.entries(x)) {
    if (k === 'id' || (k.endsWith('_id') && v !== null)) str(v,k);
    if (k.endsWith('_ids') && v !== null) arr(v,k).forEach(id => str(id,k));
    if (k.endsWith('_cents') && v !== null) integer(v,k);
    if ((k.endsWith('_at') || k === 'sales_start' || k === 'sales_end') && v !== null) utc(v,k);
    wire(v);
  }
}
function linked(x, relation, expectedId) {
  for (const key of [relation, relation + '_id']) {
    if (!(key in x)) continue;
    const value = x[key];
    eq(typeof value === 'object' && value !== null ? value.id : value, expectedId, key);
  }
}
function response(r, status) {
  eq(r.status, status, r.context + ' HTTP status');
  if (status === 204) { eq(r.bytes.length, 0, '204 response length'); return; }
  eq(r.media, 'application/json', r.context + ' media type');
  let data;
  try { data = JSON.parse(decode(r)); }
  catch { expect(decode(r).slice(0, 160), false, 'valid JSON', r.context); }
  if (status < 300) wire(data);
  return data;
}
async function ok(status, ...args) { return response(await request(...args), status); }
function errorResponse(r, status, code) {
  const x = response(r, status); obj(x, 'error envelope'); obj(x.error, 'error');
  eq(x.error.code, code, r.context + ' error.code'); str(x.error.message, 'error.message');
  expect(x.error.message, !!x.error.message.trim(), 'human-readable detail', 'error.message');
  return x.error.message;
}
async function bad(status, code, ...args) { return errorResponse(await request(...args), status, code); }
async function person() {
  const input = { email: freshEmail(), name: 'Mira ' + uid().slice(0, 8), password: 'Lantern-' + uid() };
  const x = await ok(201, 'POST', 'auth/register', null, input);
  user(x.user); fields(x.user, { name: input.name, email: input.email }); str(x.token, 'token');
  return { ...x.user, token: x.token, password: input.password };
}
async function organization(owner) {
  const input = { name: 'Paper Moon ' + uid().slice(0, 8), slug: 'org-' + uid() };
  const x = (await ok(201, 'POST', 'orgs', owner, input)).org;
  org(x); fields(x, input); return { owner, org: x, o: 'orgs/' + pathId(x.id) };
}
async function tenant() { return organization(await person()); }
async function addMember(f, p, role = 'staff') {
  const x = await ok(201, 'POST', f.o + '/members', f.owner, { email: p.email, role });
  member(x); eq(x.user.id, p.id, 'member id'); eq(x.role, role, 'role'); return x;
}
async function makeEvent(f, extra = {}, actor = f.owner) {
  const input = { ...eventInput(), ...extra };
  const x = (await ok(201, 'POST', f.o + '/events', actor, input)).event;
  event(x); linked(x,'org',f.org.id); fields(x, { title: input.title, description: input.description, timezone: input.timezone,
    status: 'draft', team_id: input.team_id ?? null, cover_url: null, tax_rate_bps: input.tax_rate_bps ?? 0 });
  for (const k of ['starts_at_local', 'ends_at_local']) eq(Date.parse(x[k] + 'Z'), Date.parse(input[k] + 'Z'), k);
  return { ...f, ev: x, e: f.o + '/events/' + pathId(x.id), public: 'events/' + pathId(x.id) };
}
async function makeType(f, extra = {}, actor = f.owner) {
  const input = { ...typeInput, ...extra };
  if ('seats' in extra) delete input.quantity;
  const t = (await ok(201, 'POST', f.e + '/ticket-types', actor, input)).ticket_type;
  tt(t); linked(t,'event',f.ev.id); fields(t, { name: input.name, price_cents: input.price_cents, fee_cents: input.fee_cents ?? 0,
    quantity: input.seats?.length ?? input.quantity, max_per_order: input.max_per_order ?? 10,
    seated: !!input.seats, remaining: input.seats?.length ?? input.quantity });
  for (const k of ['sales_start', 'sales_end']) if (input[k]) eq(Date.parse(t[k]), Date.parse(input[k]), k);
  return t;
}
async function publish(f, actor = f.owner) {
  const x = (await ok(200, 'POST', f.e + '/publish', actor)).event;
  event(x); fields(x, { id: f.ev.id, status: 'published' }); return x;
}
async function sale(type = {}, ev = {}) {
  const f = await makeEvent(await tenant(), ev);
  const t = await makeType(f, type); await publish(f);
  return { ...f, t, buyer: await person(), types: f.e + '/ticket-types', orders: f.public + '/orders',
    wait: f.public + '/ticket-types/' + pathId(t.id) + '/waitlist', seats: f.public + '/ticket-types/' + pathId(t.id) + '/seats' };
}
const line = (f, quantity = 1) => ({ ticket_type_id: f.t.id, quantity });
const basket = (f, n = 1) => ({ items: [line(f, n)] });
function bundle(x, requiredCode = true) {
  order(x.order); arr(x.tickets, 'tickets').forEach(t => ticket(t, requiredCode ? 'required' : 'optional')); return x;
}
async function buy(f, body = basket(f), who = f.buyer, key = uid()) {
  const x = bundle(await ok(201, 'POST', f.orders, who, body, keyHeader(key)));
  linked(x.order,'event',f.ev.id); linked(x.order,'user',who.id);
  if ('idempotency_key' in x.order) eq(x.order.idempotency_key,key,'idempotency_key');
  for (const t of x.tickets) linked(t,'order',x.order.id);
  return x;
}
const op = x => 'orders/' + pathId(x.order.id);
async function pay(f, x, who = f.buyer, count = 1) {
  const y = bundle(await ok(200, 'POST', op(x) + '/pay', who, card));
  fields(y.order, { id: x.order.id, status: 'paid', total_cents: x.order.total_cents });
  eq(y.tickets.length, count, 'one ticket per unit');
  eq(new Set(y.tickets.map(t => t.code)).size, count, 'distinct codes');
  for (const t of y.tickets) {
    linked(t,'order',x.order.id);
    if (x.order.items[0]?.ticket_type_id && new Set(x.order.items.map(i => i.ticket_type_id)).size === 1) linked(t,'ticket_type',x.order.items[0].ticket_type_id);
    fields(t, { holder_email: who.email, status: 'valid', transfer_count: 0 });
  }
  return y;
}
async function cancel(f, x, who = f.buyer) {
  const y = (await ok(200, 'POST', op(x) + '/cancel', who)).order;
  order(y); fields(y, { id: x.order.id, status: 'cancelled' }); return y;
}
async function paid(f, n = 1) { return pay(f, await buy(f, basket(f, n)), f.buyer, n); }
const rp = (f, x) => f.o + '/' + op(x) + '/refunds';
const refundBody = ts => ({ ticket_ids: ts.map(t => t.id) });
async function refund(f, x, ts, key = uid(), who = f.owner) {
  const y = await ok(201, 'POST', rp(f, x), who, refundBody(ts), keyHeader(key));
  obj(y.refund, 'refund'); integer(y.refund.amount_cents, 'refund.amount_cents');
  eq(y.refund.amount_cents, ts.reduce((n, t) => n + t.price_paid_cents + t.tax_cents, 0), 'refund amount');
  order(y.order); eq(y.order.id, x.order.id, 'refunded order'); return y;
}
async function detail(f, pub = true, who = pub ? null : f.owner) {
  const x = await ok(200, 'GET', pub ? f.public : f.e, who);
  event(x.event); eq(x.event.id, f.ev.id, 'event id'); arr(x.ticket_types).forEach(tt); return x;
}
async function getOrder(x, who) { return bundle(await ok(200, 'GET', op(x), who), false); }
async function getLedger(f, suffix = '', who = f.owner) {
  const x = await ok(200, 'GET', f.o + '/ledger' + suffix, who); ledger(x); return x;
}
const zeroSummary = { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 };
const ids = xs => xs.map(x => x.id);
const query = x => new URLSearchParams(x).toString();
async function list(path, who, schema) { return page(await ok(200, 'GET', path, who), schema); }
async function makeTeam(f, name, parent, who = f.owner) {
  const x = (await ok(201, 'POST', f.o + '/teams', who, { name, parent_team_id: parent?.id })).team;
  team(x); fields(x, { name, parent_team_id: parent?.id ?? null }); return x;
}
const teamPath = (f, t) => f.o + '/teams/' + pathId(t.id);
async function joinTeam(f, t, p, role = 'member', who = f.owner) {
  const x = await ok(201, 'POST', teamPath(f, t) + '/members', who, { user_id: p.id, role });
  member(x, ['lead', 'member']); fields(x, { team_id: t.id, role }); eq(x.user.id, p.id, 'team member id'); return x;
}
const promoPath = f => f.e + '/promo-codes';
async function makePromo(f, extra = {}) {
  const input = { code: 'moon-25', discount_type: 'percent', discount_value: 25, ...extra };
  const x = (await ok(201, 'POST', promoPath(f), f.owner, input)).promo_code;
  promo(x); fields(x, { code: input.code.toUpperCase(), discount_type: input.discount_type, discount_value: input.discount_value,
    active: input.active ?? true, redemptions: 0 });
  if (input.ticket_type_ids) eq(x.ticket_type_ids, input.ticket_type_ids, 'ticket_type_ids');
  if ('max_redemptions' in input) eq(x.max_redemptions, input.max_redemptions, 'max_redemptions');
  for (const k of ['starts_at', 'ends_at']) if (input[k]) eq(Date.parse(x[k]), Date.parse(input[k]), k);
  return x;
}
const tp = t => 'tickets/' + pathId(t.id);
async function move(t, from, to) {
  const x = (await ok(200, 'POST', tp(t) + '/transfer', from, { to_email: to.email })).ticket;
  ticket(x, 'optional'); fields(x, { id: t.id, transfer_count: t.transfer_count + 1, seat: t.seat,
    holder_email: to.email, price_paid_cents: t.price_paid_cents, fee_cents: t.fee_cents, tax_cents: t.tax_cents });
  return x;
}
const scan = (f, t) => ['POST', f.e + '/check-in', f.owner, { code: t.code }];
function form(data, filename, type) {
  const f = new FormData(); f.append('file', new Blob([data], { type }), filename); return f;
}
const csvForm = data => form(data, 'guests.csv', 'text/csv');
const csvHeader = 'email,name,ticket_type\r\n';
const seatBody = (f, ...seats) => ({ items: [{ ticket_type_id: f.t.id, seats }] });

const runtime = (q, fn) => check('Runtime and precedence', '§2', q, fn);
const auth = (q, fn) => check('Auth, orgs and members', '§4', q, fn);
const events = (q, fn) => check('Events and ticket types', '§5', q, fn);
const orders = (q, fn) => check('Orders and payments', '§6', q, fn);
const finances = (q, fn) => check('Refunds, ledger and waitlist', '§7', q, fn);
const door = (q, fn) => check('Check-in, attendees, CSV and covers', '§8', q, fn);
const hooks = (q, fn) => check('Webhooks', '§9', q, fn);
const teams = (s, q, fn) => check('Teams', 'A§' + s, q, fn);
const promos = (q, fn) => check('Promo codes', 'B§1', q, fn);
const fees = (q, fn) => check('Fees and tax', 'B§2', q, fn);
const seats = (q, fn) => check('Reserved seats', 'B§3', q, fn);
const transfers = (q, fn) => check('Ticket transfers', 'B§4', q, fn);

runtime('GET /api/health returns 200', async () => fields(await ok(200, 'GET', 'health'), { status: 'ok' }));
runtime('401, 404, 403, 400, then 409 — authentication first', async () => {
  const f = await tenant();
  for (const who of [null, { token: uid() }])
    await bad(401, 'unauthenticated', 'PATCH', f.o + '/members/' + uid(), who, { role: 'astronomer' });
});
runtime('404 ... the caller isn’t allowed to see it', async () => {
  const f = await tenant(), other = await person();
  await bad(404, 'not_found', 'PATCH', f.o + '/members/' + pathId(f.owner.id), other, { role: 'astronomer' });
});
runtime('403 ... not allowed to perform this action', async () => {
  const f = await tenant(), staff = await person(); await addMember(f, staff);
  await bad(403, 'forbidden', 'PATCH', f.o + '/members/' + pathId(f.owner.id), staff, { role: 'astronomer' });
});
runtime('400, then 409', async () => {
  const f = await sale({ quantity: 1, max_per_order: 1 });
  await buy(f);
  await bad(400, 'max_per_order_exceeded', 'POST', f.orders, f.buyer, basket(f, 2), keyHeader(uid()));
  await bad(409, 'sold_out', 'POST', f.orders, f.buyer, basket(f), keyHeader(uid()));
});
auth('POST /api/auth/register — 201 {user, token}', person);
auth('POST /api/auth/login — 200 {user, token}', async () => {
  const p = await person(), x = await ok(200, 'POST', 'auth/login', null, { email: p.email.toUpperCase(), password: p.password });
  user(x.user); fields(x.user, { id: p.id, name: p.name }); str(x.token, 'token');
  const me = (await ok(200, 'GET', 'me', x)).user; user(me); eq(me.id, p.id);
});
auth('GET /api/me — 200 {user}', async () => {
  const p = await person(), u = (await ok(200, 'GET', 'me', p)).user; user(u); fields(u, { id: p.id, name: p.name, email: p.email });
});
auth('After logout, that token is rejected with 401', async () => {
  const p = await person(); await ok(204, 'POST', 'auth/logout', p); await bad(401, 'unauthenticated', 'GET', 'me', p);
});
auth('Passwords are 10 to 1,024 characters', async () => {
  for (const n of [9, 10, 1024, 1025]) {
    const input = { email: freshEmail(), name: 'Nia Cloud', password: 'a'.repeat(n) };
    if (n === 9 || n === 1025) await bad(400, 'validation_error', 'POST', 'auth/register', null, input);
    else { const x = await ok(201, 'POST', 'auth/register', null, input); user(x.user); str(x.token, 'token'); }
  }
});
auth('Duplicate email ... comparison is case-insensitive', async () => {
  const p = await person(); await bad(409, 'email_taken', 'POST', 'auth/register', null, { email: p.email.toUpperCase(), password: p.password, name: p.name });
});
auth('same message whether the email exists or not', async () => {
  const p = await person();
  const fail = email => bad(401, 'unauthenticated', 'POST', 'auth/login', null, { email, password: 'incorrect-password' });
  eq(await fail(freshEmail()), await fail(p.email), 'login failure messages');
});
auth('More than 10 failed logins for one email within 60 seconds', async () => {
  const p = await person(), start = Date.now();
  for (let i = 0; i < 10; ++i)
    await bad(401, 'unauthenticated', 'POST', 'auth/login', null, { email: p.email, password: 'incorrect-password' });
  await bad(429, 'rate_limited', 'POST', 'auth/login', null, { email: p.email, password: 'incorrect-password' });
  await bad(429, 'rate_limited', 'POST', 'auth/login', null, { email: p.email, password: p.password });
  expect(Date.now() - start, Date.now() - start < 60000, 'under 60000 ms', 'rate-limit fixture window');
});
auth('POST /api/orgs — 201 {org}, and the creator becomes owner', async () => {
  const f = await tenant(); const xs = await list(f.o + '/members', f.owner, member);
  eq(xs.map(m => [m.user.id, m.role]), [[f.owner.id, 'owner']]);
});
auth('list of orgs the caller belongs to, each with the caller’s role', async () => {
  const f = await tenant(), p = await person(); const mine = await organization(p); await addMember(f, p);
  const xs = await list('orgs', p, x => { org(x); one(x.role, ['owner', 'staff'], 'org.role'); });
  eq(xs.map(x => [x.id, x.role]).sort(), [[mine.org.id, 'owner'], [f.org.id, 'staff']].sort());
});
auth('GET /api/orgs/{orgId} — 200 {org}', async () => {
  const f = await tenant(); const x = (await ok(200, 'GET', f.o, f.owner)).org; org(x); fields(x, { id: f.org.id, name: f.org.name, slug: f.org.slug });
});
auth('Slugs are lowercase letters, digits and hyphens, 3 to 40 characters', async () => {
  const f = await tenant();
  for (const slug of ['ab', 'a'.repeat(41), 'Bad-Slug', 'bad_slug']) await bad(400, 'validation_error', 'POST', 'orgs', f.owner, { name: 'Paper Moon', slug });
  await bad(409, 'slug_taken', 'POST', 'orgs', f.owner, { name: 'Second Moon', slug: f.org.slug });
});
auth('POST ... members — 201 {user, role}', async () => { const f = await tenant(); await addMember(f, await person()); });
auth('GET ... members — paginated list of {user, role}', async () => {
  const f = await tenant(), p = await person(); await addMember(f, p);
  eq((await list(f.o + '/members', p, member)).map(m => [m.user.id, m.role]), [[f.owner.id, 'owner'], [p.id, 'staff']]);
});
auth('PATCH ... members/{userId} — 200 {user, role}', async () => {
  const f = await tenant(), p = await person(); await addMember(f, p);
  const x = await ok(200, 'PATCH', f.o + '/members/' + pathId(p.id), f.owner, { role: 'owner' }); member(x); eq(x.user.id, p.id); eq(x.role, 'owner');
});
auth('DELETE ... members/{userId} — 204', async () => {
  const f = await tenant(), p = await person(); await addMember(f, p);
  await ok(204, 'DELETE', f.o + '/members/' + pathId(p.id), f.owner); await bad(404, 'not_found', 'GET', f.o, p);
});
auth('Adding a member requires an existing user ... already a member ... 409', async () => {
  const f = await tenant();
  await bad(404, 'not_found', 'POST', f.o + '/members', f.owner, { email: freshEmail(), role: 'staff' });
  await bad(409, 'already_member', 'POST', f.o + '/members', f.owner, { email: f.owner.email, role: 'staff' });
  const p = await person(), path = f.o + '/members/' + pathId(p.id);
  await bad(404, 'not_found', 'PATCH', path, f.owner, { role: 'staff' }); await bad(404, 'not_found', 'DELETE', path, f.owner);
});
auth('Removing or demoting the last owner returns 409', async () => {
  const f = await tenant(), path = f.o + '/members/' + pathId(f.owner.id);
  await bad(409, 'last_owner', 'PATCH', path, f.owner, { role: 'staff' }); await bad(409, 'last_owner', 'DELETE', path, f.owner);
});
events('201 {event} with status draft', async () => {
  const f = await makeEvent(await tenant());
  eq(Date.parse(f.ev.starts_at), Date.parse(future + '-06-12T14:00Z')); eq(Date.parse(f.ev.ends_at), Date.parse(future + '-06-12T18:00Z'));
});
events('paginated list, all statuses', async () => {
  const f = await tenant(), draft = await makeEvent(f), live = await makeEvent(f), closed = await makeEvent(f);
  await makeType(live); await publish(live); await ok(200, 'POST', closed.e + '/cancel', f.owner);
  eq((await list(f.o + '/events', f.owner, event)).map(e => [e.id, e.status]), [[draft.ev.id, 'draft'], [live.ev.id, 'published'], [closed.ev.id, 'cancelled']]);
});
events('GET ... {event, ticket_types}, any status', async () => {
  const f = await makeEvent(await tenant()), t = await makeType(f);
  eq(ids((await detail(f, false)).ticket_types), [t.id]);
});
events('PATCH changes only the fields sent', async () => {
  const f = await makeEvent(await tenant()), x = (await ok(200, 'PATCH', f.e, f.owner, { title: 'New Moon' })).event;
  event(x); for (const k of ['id','description','timezone','starts_at','ends_at','team_id','tax_rate_bps','status','cover_url']) eq(x[k], f.ev[k], k);
  eq(x.title, 'New Moon');
});
events('Publishing an event that is already published returns 200 and changes nothing', async () => {
  const f = await makeEvent(await tenant()); await bad(409, 'no_ticket_types', 'POST', f.e + '/publish', f.owner);
  await makeType(f); eq(await publish(f), await publish(f));
});
events('Editing, publishing or cancelling a cancelled event ... event_cancelled', async () => {
  const f = await sale(); const x = (await ok(200, 'POST', f.e + '/cancel', f.owner)).event; event(x); fields(x, { id: f.ev.id, status: 'cancelled' });
  for (const [method, path, body] of [['PATCH', f.e, { title: 'Revival' }], ['POST', f.e + '/publish'], ['POST', f.e + '/cancel'],
    ['POST', f.types, typeInput], ['PATCH', f.types + '/' + pathId(f.t.id), { quantity: 9 }]])
    await bad(409, 'event_cancelled', method, path, f.owner, body);
});
events('201 {ticket_type} — sales_start and sales_end are UTC timestamps', async () => {
  const f = await makeEvent(await tenant()); await makeType(f, { sales_start: '2020-01-01T00:00:00Z', sales_end: future + '-05-01T10:00:00Z', max_per_order: 3 });
});
events('PATCH ... ticket-types/{ttId} — 200 {ticket_type}', async () => {
  const f = await sale(), t = (await ok(200, 'PATCH', f.types + '/' + pathId(f.t.id), f.owner, { quantity: 11, price_cents: 13 })).ticket_type;
  tt(t); fields(t, { id: f.t.id, name: f.t.name, quantity: 11, remaining: 11, price_cents: 13 });
});
events('price_cents ... quantity ... max_per_order', async () => {
  const f = await makeEvent(await tenant());
  for (const extra of [{ price_cents: -1 }, { price_cents: 1e8 + 1 }, { price_cents: 0.5 }, { quantity: 0 }, { quantity: 1e6 + 1 }, { max_per_order: 0 }, { max_per_order: 1001 }])
    await bad(400, 'validation_error', 'POST', f.e + '/ticket-types', f.owner, { ...typeInput, ...extra });
});
events('GET /api/events ... org={slug} limits it to one org', async () => {
  const f = await sale(); await makeEvent(f);
  eq(ids(await list('events?' + query({ org: f.org.slug }), null, event)), [f.ev.id]);
  eq(await list('events?' + query({ org: 'org-' + uid() }), null, event), []);
});
events('GET /api/events/{eventId} ... for published events only', async () => {
  const f = await sale(); const x = await detail(f); eq(ids(x.ticket_types), [f.t.id]); fields(x.event, { status: 'published', team_id: null, tax_rate_bps: 0 });
  fields(x.ticket_types[0], { fee_cents: 0, seated: false, remaining: f.t.quantity });
});
events('Draft and cancelled events return 404 on the public routes', async () => {
  const f = await makeEvent(await tenant()), p = await person(), t = await makeType(f);
  for (const status of ['draft','cancelled']) {
    if (status === 'cancelled') await ok(200, 'POST', f.e + '/cancel', f.owner);
    await bad(404, 'not_found', 'GET', f.public); await bad(404, 'not_found', 'POST', f.public + '/orders', p, basket({ t }), keyHeader(uid()));
  }
});
events('Unknown zones ... DST jump forward ... resolves to the earlier occurrence', async () => {
  const f = await tenant(), args = ['POST', f.o + '/events', f.owner];
  await bad(400, 'validation_error', ...args, { ...eventInput(), timezone: 'Nowhere/Lantern' });
  await bad(400, 'invalid_local_time', ...args, { ...eventInput(), starts_at_local: '2027-03-14T02:30', ends_at_local: '2027-03-14T04:00' });
  await bad(400, 'validation_error', ...args, { ...eventInput(), ends_at_local: eventInput().starts_at_local });
  const x = await makeEvent(f, { starts_at_local: '2027-11-07T01:30', ends_at_local: '2027-11-07T03:00' });
  eq(Date.parse(x.ev.starts_at), Date.parse('2027-11-07T05:30:00Z'));
});
events('Lowering quantity below the number sold plus held returns 409', async () => {
  const f = await sale(); await paid(f); await buy(f);
  await bad(409, 'quantity_below_sold', 'PATCH', f.types + '/' + pathId(f.t.id), f.owner, { quantity: 1 });
});

orders('A successful order holds its inventory ... returns expires_at', async () => {
  const f = await sale(), x = await buy(f, basket(f, 2));
  fields(x.order, { status: 'pending', subtotal_cents: 850, total_cents: 850, discount_cents: 0, tax_cents: 0, fees_cents: 0 });
  eq(x.tickets, []); expect(x.order.items.length,x.order.items.length > 0,'at least one item','order.items');
  for (const i of x.order.items) linked(i,'ticket_type',f.t.id);
  if (x.order.items.every(i => 'quantity' in i)) eq(x.order.items.reduce((sum,i) => sum+i.quantity,0),2);
  eq((await detail(f)).ticket_types[0].remaining, f.t.quantity - 2);
});
orders('A successful payment ... issues one ticket per unit bought', async () => {
  const f = await sale(), x = await paid(f, 3);
  eq(new Set(ids(x.tickets)).size, 3); for (const t of x.tickets) fields(t, { price_paid_cents: 425, fee_cents: 0, tax_cents: 0, seat: null });
  const l = await getLedger(f); eq(l.items.length, 1); fields(l.items[0], { type: 'payment', amount_cents: 1275 });
});
orders('Cancelling a pending order releases its inventory immediately', async () => {
  const f = await sale(), x = await buy(f); await cancel(f, x); eq((await detail(f)).ticket_types[0].remaining, f.t.quantity);
  await bad(409, 'invalid_order_state', 'POST', op(x) + '/cancel', f.buyer);
});
orders('GET /api/orders/{orderId} — buyer, or owner or staff', async () => {
  const f = await sale(), x = await paid(f), p = await person(); await addMember(f, p);
  for (const who of [f.buyer, f.owner, p]) {
    const y = await getOrder(x, who); eq(y.order.id, x.order.id); eq(ids(y.tickets), ids(x.tickets)); eq(y.tickets[0].code, x.tickets[0].code);
  }
});
orders('GET /api/me/orders — paginated list of the caller’s orders', async () => {
  const f = await sale(), mine = await buy(f), other = await person(); await buy(f, basket(f), other);
  eq(ids(await list('me/orders', f.buyer, order)), [mine.order.id]);
});
orders('GET /api/me/tickets — tickets whose holder_email is the caller’s email', async () => {
  const f = await sale(), x = await paid(f); eq(ids(await list('me/tickets', f.buyer, t => ticket(t, 'required'))), ids(x.tickets));
});
orders('GET ... /orgs/{orgId}/orders — orders for the org’s events', async () => {
  const f = await sale(), x = await buy(f), y = await paid(f); eq(ids(await list(f.o + '/orders', f.owner, order)), [x.order.id, y.order.id]);
});
check('Runtime and precedence', '§3', 'paying or cancelling one that isn’t theirs is a 403. For anyone else it is a 404', async () => {
  const f = await sale(), x = await paid(f), other = await person(), staff = await person(); await addMember(f, staff);
  for (const who of [f.owner, staff, other]) for (const action of ['pay', 'cancel']) {
    const visible = who !== other;
    await bad(visible ? 403 : 404, visible ? 'forbidden' : 'not_found', 'POST', op(x) + '/' + action, who, action === 'pay' ? { card_number: 'bad' } : undefined);
  }
  await bad(404, 'not_found', 'GET', op(x), other);
});
orders('A ticket type that doesn’t belong to this event returns 400', async () => {
  const f = await sale(), otherEvent = await makeEvent(f), t = await makeType(otherEvent);
  await bad(400, 'validation_error', 'POST', f.orders, f.buyer, basket({ t }), keyHeader(uid()));
});
orders('If any line can’t be filled, nothing is held', async () => {
  const f = await sale(), t = await makeType(f, { name: 'Balcony', quantity: 1 });
  await bad(409, 'sold_out', 'POST', f.orders, f.buyer, { items: [line(f), line({ t }, 2)] }, keyHeader(uid()));
  eq((await detail(f)).ticket_types.find(x => x.id === f.t.id)?.remaining, f.t.quantity);
});
orders('Lines for the same ticket type are added together', async () => {
  const f = await sale({ max_per_order: 2 });
  await bad(400, 'max_per_order_exceeded', 'POST', f.orders, f.buyer, { items: [line(f, 2), line(f)] }, keyHeader(uid()));
});
orders('Ordering outside the sales window ... returns 409', async () => {
  for (const extra of [{ sales_end: '2020-01-01T00:00:00Z' }, { sales_start: future + '-01-01T00:00:00Z' }]) {
    const f = await sale(extra); await bad(409, 'sales_closed', 'POST', f.orders, f.buyer, basket(f), keyHeader(uid()));
  }
});
orders('If the order total is 0, it is created directly as paid', async () => {
  const f = await sale({ price_cents: 0 }), x = await buy(f);
  fields(x.order, { status: 'paid', total_cents: 0 }); eq(x.tickets.length, 1); fields(x.tickets[0], { holder_email: f.buyer.email, status: 'valid', seat: null, transfer_count: 0 });
  const l = await getLedger(f); eq(l.items, []); fields(l.summary, zeroSummary);
});
orders('Idempotency-Key is required, 1 to 255 printable ASCII characters', async () => {
  const f = await sale();
  for (const key of [undefined, '', 'x'.repeat(256), 'xé']) await bad(400, 'validation_error', 'POST', f.orders, f.buyer, basket(f), keyHeader(key));
  await buy(f, basket(f), f.buyer, '!'); await buy(f, basket(f), f.buyer, 'y'.repeat(255));
});
orders('same key with the same body returns the original response ... Line order and how lines are split', async () => {
  const f = await sale(), t = await makeType(f, { name: 'Stalls' }), key = uid();
  const a = { items: [line(f, 2), line({ t })] }, b = { items: [line({ t }), line(f), line(f)] };
  const first = await buy(f, a, f.buyer, key);
  await pay(f, first, f.buyer, 3); eq(await buy(f, a, f.buyer, key), first, 'replay after payment'); eq(await buy(f, b, f.buyer, key), first);
  eq(ids(await list('me/orders', f.buyer, order)), [first.order.id]);
});
orders('same key with a different body returns 409 idempotency_conflict', async () => {
  const f = await sale(), key = uid(); await buy(f, basket(f), f.buyer, key);
  await bad(409, 'idempotency_conflict', 'POST', f.orders, f.buyer, basket(f, 2), keyHeader(key));
});
orders('Keys are scoped per user ... A request that failed doesn’t use up its key', async () => {
  const f = await sale({ quantity: 1 }), key = uid(), first = await buy(f);
  await bad(409, 'sold_out', 'POST', f.orders, f.buyer, basket(f), keyHeader(key)); await cancel(f, first);
  const second = await buy(f, basket(f), f.buyer, key); await cancel(f, second);
  const third = await buy(f, basket(f), f.owner, key); expect(third.order.id, third.order.id !== second.order.id, 'distinct order id', 'user key scope');
});
orders('Concurrent requests with the same key must still produce exactly one order', async () => {
  const f = await sale(), key = uid();
  const rs = await Promise.all(Array.from({ length: 10 }, () => request('POST', f.orders, f.buyer, basket(f), keyHeader(key))));
  const xs = rs.map(r => bundle(response(r, 201))); xs.forEach(x => eq(x, xs[0]));
  eq(ids(await list('me/orders', f.buyer, order)), [xs[0].order.id]); eq((await detail(f)).ticket_types[0].remaining, f.t.quantity - 1);
});
orders('Orders are all-or-nothing ... sold_out', async () => {
  const f = await sale({ quantity: 1 });
  const rs = await Promise.all(Array.from({ length: 10 }, () => request('POST', f.orders, f.buyer, basket(f), keyHeader(uid()))));
  eq(rs.filter(r => r.status === 201).length, 1);
  for (const r of rs) if (r.status === 201) bundle(response(r, 201)); else errorResponse(r, 409, 'sold_out');
  eq((await detail(f)).ticket_types[0].remaining, 0);
});
orders('payment_declined ... order stays pending. Any other value returns 400 invalid_card', async () => {
  const f = await sale(), x = await buy(f);
  await bad(402, 'payment_declined', 'POST', op(x) + '/pay', f.buyer, { card_number: '4000000000000002' });
  await bad(400, 'invalid_card', 'POST', op(x) + '/pay', f.buyer, { card_number: '123' });
  eq((await getOrder(x, f.buyer)).order.status, 'pending'); eq((await getLedger(f)).items.length, 0);
});
orders('Paying twice must never charge twice or issue tickets twice', async () => {
  const f = await sale(), x = await buy(f);
  const rs = await Promise.all([1,2].map(() => request('POST', op(x) + '/pay', f.buyer, card)));
  eq(rs.map(r => r.status).sort(), [200,409]);
  for (const r of rs) if (r.status === 200) bundle(response(r, 200)); else errorResponse(r, 409, 'invalid_order_state');
  eq((await getOrder(x, f.buyer)).tickets.length, 1); eq((await getLedger(f)).items.length, 1);
});
finances('201 {refund, order} ... partially_refunded ... refunded', async () => {
  const f = await sale(), x = await paid(f, 2);
  eq((await refund(f, x, [x.tickets[0]])).order.status, 'partially_refunded');
  eq((await refund(f, x, [x.tickets[1]])).order.status, 'refunded');
  for (const t of (await getOrder(x, f.buyer)).tickets) fields(t, { status: 'void', refunded_cents: 425 });
  eq((await detail(f)).ticket_types[0].remaining, f.t.quantity);
});
finances('Only orders that are paid or partially_refunded can be refunded', async () => {
  const f = await sale(), x = await paid(f); await refund(f, x, x.tickets);
  // All tickets in a fully refunded order are void. The spec assigns both
  // conflicts 409 without ordering their codes.
  const r = await request('POST', rp(f, x), f.owner, refundBody(x.tickets), keyHeader(uid()));
  const body = response(r, 409); obj(body.error); one(body.error.code, ['already_refunded','invalid_order_state'], 'overlapping state conflicts'); str(body.error.message, 'error.message');
});
finances('If any ticket fails, nothing is refunded', async () => {
  const f = await sale(), x = await paid(f, 3), y = await paid(f);
  await bad(400, 'validation_error', 'POST', rp(f, x), f.owner, refundBody([x.tickets[0], y.tickets[0]]), keyHeader(uid()));
  await refund(f, x, [x.tickets[0]]);
  await bad(409, 'already_refunded', 'POST', rp(f, x), f.owner, refundBody([x.tickets[1], x.tickets[0]]), keyHeader(uid()));
  await ok(200, ...scan(f, x.tickets[2]));
  await bad(409, 'ticket_checked_in', 'POST', rp(f, x), f.owner, refundBody(x.tickets.slice(1)), keyHeader(uid()));
  const l = await getLedger(f); eq(l.summary.refunded_cents, 425); eq((await getOrder(x, f.buyer)).tickets.find(t => t.id === x.tickets[1].id)?.status, 'valid');
});
finances('Refunds are idempotent in the same way as orders', async () => {
  const f = await sale(), x = await paid(f, 2), key = uid();
  const first = await refund(f, x, [x.tickets[0]], key);
  eq(await refund(f, x, [x.tickets[0]], key), first);
  await bad(409, 'idempotency_conflict', 'POST', rp(f, x), f.owner, refundBody([x.tickets[1]]), keyHeader(key));
  eq((await getLedger(f)).items.filter(i => i.type === 'refund').length, 1);
});
finances('summary ... covers the whole org, whatever page is returned', async () => {
  const f = await sale(), x = await paid(f, 2); await refund(f, x, [x.tickets[0]]);
  const first = await getLedger(f, '?limit=1'); eq(first.items.length, 1); fields(first.items[0], { type: 'payment', amount_cents: 850 }); linked(first.items[0],'order',x.order.id); linked(first.items[0],'org',f.org.id);
  str(first.next_cursor, 'next_cursor'); const second = await getLedger(f, '?' + query({ limit: 1, cursor: first.next_cursor }));
  eq(second.items.length, 1); fields(second.items[0], { type: 'refund', amount_cents: 425 }); linked(second.items[0],'order',x.order.id); linked(second.items[0],'org',f.org.id); eq(second.next_cursor, null);
  fields(first.summary, { ...zeroSummary, gross_cents: 850, refunded_cents: 425, net_cents: 425 }); eq(second.summary, first.summary);
});
finances('Joining ... remaining is 0 ... joining twice returns 409', async () => {
  const f = await sale({ quantity: 1 }), p = await person(); await bad(409, 'not_sold_out', 'POST', f.wait, p); await buy(f);
  fields(await ok(201, 'POST', f.wait, p), { position: 1 }); await bad(409, 'already_on_waitlist', 'POST', f.wait, p);
  fields(await ok(200, 'GET', f.wait + '/me', p), { position: 1 });
});
finances('When someone leaves or is promoted, everyone behind them moves up', async () => {
  const f = await sale({ quantity: 1 }), x = await buy(f), a = await person(), b = await person();
  for (const [i, p] of [a,b].entries()) fields(await ok(201, 'POST', f.wait, p), { position: i + 1 });
  await ok(204, 'DELETE', f.wait, a); await bad(404, 'not_found', 'DELETE', f.wait, a);
  fields(await ok(200, 'GET', f.wait + '/me', b), { position: 1 });
  await cancel(f, x); await bad(404, 'not_found', 'GET', f.wait + '/me', b);
  const xs = await list('me/orders', b, order); eq(xs.length, 1); fields(xs[0], { status: 'pending', subtotal_cents: 425, discount_cents: 0 });
  eq((await detail(f)).ticket_types[0].remaining, 0);
});

// Parse UTF-8 CSV, including quoted commas, doubled quotes, CRLF and embedded newlines.
function parseCsv(bytes) {
  const s = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const rows = []; let row = [], field = '', quoted = false, closed = false;
  for (let i = 0; i < s.length; ++i) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (s[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === ',') { row.push(field); field = ''; closed = false; }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = ''; closed = false;
    } else if (c === '"' && !field && !closed) quoted = true;
    else {
      expect(c, !closed && c !== '"', 'valid CSV field', 'CSV quoting'); field += c;
    }
  }
  eq(quoted, false, 'unterminated CSV quote');
  if (row.length || field || closed) { row.push(field); rows.push(row); }
  return rows;
}
async function exportCsv(f, who = f.owner) {
  const r = await request('GET', f.e + '/attendees.csv', who); eq(r.status, 200); eq(r.media, 'text/csv');
  const [header, ...data] = parseCsv(r.bytes);
  eq(header, ['ticket_id','email','name','ticket_type','seat','status','checked_in_at'], 'CSV header');
  return data.map(row => {
    eq(row.length, header.length, 'CSV column count');
    const x = Object.fromEntries(header.map((k, i) => [k, row[i]])); str(x.ticket_id, 'ticket_id'); email(x.email);
    str(x.ticket_type, 'ticket_type'); one(x.status, ['checked_in','valid','void'], 'CSV status');
    if (x.checked_in_at || x.status === 'checked_in') utc(x.checked_in_at, 'CSV checked_in_at');
    return x;
  });
}
const importPath = f => f.e + '/attendees/import';
door('A valid ticket for this event becomes checked_in with a checked_in_at timestamp', async () => {
  const f = await sale(), x = await paid(f); const t = (await ok(200, ...scan(f, x.tickets[0]))).ticket;
  ticket(t); fields(t, { id: x.tickets[0].id, status: 'checked_in', seat: null, holder_email: f.buyer.email });
});
door('If two scanners submit the same code ... exactly one gets 200', async () => {
  const f = await sale(), x = await paid(f), args = scan(f, x.tickets[0]);
  const rs = await Promise.all([request(...args), request(...args)]); eq(rs.map(r => r.status).sort(), [200,409]);
  for (const r of rs) if (r.status === 200) ticket(response(r, 200).ticket); else errorResponse(r, 409, 'already_checked_in');
});
door('A void ticket returns 409 ticket_void ... a ticket for a different event returns 404', async () => {
  const f = await sale(), x = await paid(f), g = await makeEvent(f);
  await bad(404, 'not_found', ...scan(g, x.tickets[0])); await bad(404, 'not_found', ...scan(f, { code: uid() }));
  await refund(f, x, x.tickets); await bad(409, 'ticket_void', ...scan(f, x.tickets[0]));
});
door('q= matches a case-insensitive substring ... % and _ are matched literally', async () => {
  const f = await sale(), x = await paid(f), path = f.e + '/attendees?';
  for (const q of [f.buyer.email.slice(2, 15).toUpperCase(), f.buyer.name.slice(1, 4).toUpperCase()])
    eq(ids(await list(path + query({ q }), f.owner, ticket)), ids(x.tickets));
  for (const q of ['%', '_']) eq(await list(path + query({ q }), f.owner, ticket), []);
});
door('Columns are email, name, ticket_type ... invalid rows are skipped', async () => {
  const f = await sale({ fee_cents: 55 }, { tax_rate_bps: 1300 }), address = freshEmail();
  const csv = csvHeader + 'bad-address,Bad,' + f.t.name + '\r\n' + address + ',"Zoë, ""Lune""",' + f.t.name + '\r\n' + freshEmail() + ',Nia,Missing type\r\n';
  const x = await ok(200, 'POST', importPath(f), f.owner, csvForm(csv)); eq(x.imported, 1);
  arr(x.errors).forEach(e => { integer(e.row, 'error.row', 1); str(e.reason, 'error.reason'); }); eq(x.errors.map(e => e.row).sort(), [1,3]);
  const xs = await list(f.e + '/attendees', f.owner, ticket); eq(xs.length, 1); linked(xs[0],'order',null);
  fields(xs[0], { holder_email: address, status: 'valid', price_paid_cents: 0, fee_cents: 0, tax_cents: 0, seat: null });
  eq((await getLedger(f)).items, []); eq(await list(f.o + '/orders', f.owner, order), []);
  const rows = await exportCsv(f); eq(rows.length, 1); fields(rows[0], { ticket_id: xs[0].id, email: address, name: 'Zoë, "Lune"', ticket_type: f.t.name });
});
door('every ticket of the event in every status', async () => {
  const f = await sale(), x = await paid(f, 3);
  await refund(f, x, [x.tickets[0]]); const scanned = (await ok(200, ...scan(f, x.tickets[1]))).ticket;
  const rows = await exportCsv(f); eq(rows.length, 3);
  for (const [i, status] of ['void','checked_in','valid'].entries()) {
    const row = rows.find(r => r.ticket_id === x.tickets[i].id); obj(row, 'ticket in export');
    fields(row, { status, name: f.buyer.name, email: f.buyer.email, ticket_type: f.t.name });
    if (status === 'checked_in') eq(Date.parse(row.checked_in_at), Date.parse(scanned.checked_in_at));
  }
});
door('whole import is rejected with 409 sold_out and nothing is created', async () => {
  const f = await sale({ quantity: 1 });
  await bad(409, 'sold_out', 'POST', importPath(f), f.owner, csvForm(csvHeader + [freshEmail(),freshEmail()].map(a => a + ',Nia,Gallery').join('\n')));
  eq(await list(f.e + '/attendees', f.owner, ticket), []); eq((await detail(f)).ticket_types[0].remaining, 1);
});
door('over 1 MB ... or with more than 1,000 data rows returns 413', async () => {
  const f = await sale({ quantity: 2000 });
  for (const file of [csvHeader + freshEmail() + ',' + 'a'.repeat(1048576) + ',Gallery',
    csvHeader + Array.from({ length: 1001 }, () => freshEmail() + ',Mira,Gallery').join('\n')])
    await bad(413, 'payload_too_large', 'POST', importPath(f), f.owner, csvForm(file));
});
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgTPgAAAHPAVoiWNChAAAAAElFTkSuQmCC', 'base64');
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A+V6KKK/1cP4jP//Z', 'base64');
door('Served with the correct Content-Type. A new upload replaces the old one', async () => {
  const f = await sale();
  for (const [bytes, mime, magic] of [[png,'image/png',[137,80,78,71,13,10,26,10]], [jpeg,'image/jpeg',[255,216,255]]]) {
    const x = await ok(200, 'PUT', f.e + '/cover', f.owner, form(bytes, 'misleading.txt', 'text/plain')); str(x.cover_url, 'cover_url');
    eq((await detail(f)).event.cover_url, x.cover_url);
    const r = await request('GET', f.public + '/cover'); eq(r.status, 200); eq(r.media, mime); eq([...r.bytes.slice(0, magic.length)], magic);
  }
});
door('Anything else returns 400 unsupported_media_type', async () => {
  const f = await sale(); await bad(400, 'unsupported_media_type', 'PUT', f.e + '/cover', f.owner, form('plain text', 'fake.png', 'image/png'));
});
door('A file over 5 MB ... returns 413 payload_too_large', async () => {
  const f = await sale();
  // Insert a valid large tEXt chunk before IEND so the input violates only size.
  const text = Buffer.alloc(5242880, 97); text.write('Note\0');
  const chunk = Buffer.alloc(text.length + 12); chunk.writeUInt32BE(text.length);
  chunk.write('tEXt',4); text.copy(chunk,8); let crc = 0xffffffff;
  for (const byte of chunk.subarray(4,-4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((~crc) >>> 0,chunk.length-4);
  const data = Buffer.concat([png.subarray(0,-12),chunk,png.subarray(-12)]);
  await bad(413, 'payload_too_large', 'PUT', f.e + '/cover', f.owner, form(data, 'large.png', 'image/png'));
});
function hookUrl() {
  // Operator-controlled target only. A POST to health may fail; a failed attempt still counts.
  return process.env.WEBHOOK_RECEIVER_URL || new URL('health', base()).href;
}
async function makeHook(f, who = f.owner, events = webhookEvents) {
  const url = hookUrl();
  const r = await request('POST', f.o + '/webhooks', who, { url, events });
  if (r.status === 400 && !process.env.WEBHOOK_RECEIVER_URL) {
    const message = errorResponse(r,400,'validation_error');
    expect({status:r.status,message},false,'an allowed callback URL (WEBHOOK_RECEIVER_URL)','webhook fixture: API declined its own health URL');
  }
  const x = response(r,201);
  webhook(x.webhook); linked(x.webhook,'org',f.org.id); str(x.secret, 'secret'); eq(x.webhook.url, url); eq([...x.webhook.events].sort(), [...events].sort()); return x;
}
const hookPath = (f, h) => f.o + '/webhooks/' + pathId(h.webhook.id);
function attempt(x) {
  obj(x); if (x.status_code !== null) integer(x.status_code, 'status_code', 100, 599);
  utc(x.created_at, 'created_at');
}
hooks('201 {webhook, secret}. The secret is shown only here', async () => {
  const f = await tenant(), h = await makeHook(f); const xs = await list(f.o + '/webhooks', f.owner, webhook);
  eq(ids(xs), [h.webhook.id]); eq('secret' in xs[0], false); eq(JSON.stringify(xs).includes(h.secret), false, 'secret disclosed');
});
hooks('DELETE ... webhooks/{webhookId} — 204', async () => {
  const f = await tenant(), h = await makeHook(f); await ok(204, 'DELETE', hookPath(f,h), f.owner); eq(await list(f.o + '/webhooks', f.owner, webhook), []);
});
hooks('paginated list of attempts, each with status_code ... and created_at', async () => {
  const f = await sale(), h = await makeHook(f, f.owner, ['order.paid']); await paid(f);
  const end = Date.now() + 30000;
  do {
    const xs = await list(hookPath(f,h) + '/deliveries', f.owner, attempt);
    if (xs.length) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() < end);
  expect(0, false, 'at least one delivery attempt within observation window', 'asynchronous delivery');
});
hooks('Only http and https URLs are accepted', async () => {
  const f = await tenant(); await bad(400, 'validation_error', 'POST', f.o + '/webhooks', f.owner, { url: 'ftp://example.test/receipt', events: ['order.paid'] });
});

teams(1, '201 {team} ... paginated list of teams, each with id, name and parent_team_id', async () => {
  const f = await tenant(), root = await makeTeam(f, 'Meadow'), child = await makeTeam(f, 'Reeds', root);
  const xs = await list(f.o + '/teams', f.owner, team); eq(xs.map(x => [x.id,x.name,x.parent_team_id]), [[root.id,'Meadow',null],[child.id,'Reeds',root.id]]);
});
teams(1, 'PATCH ... name, parent_team_id (either, or both)', async () => {
  const f = await tenant(), a = await makeTeam(f,'Aster'), b = await makeTeam(f,'Birch');
  const x = (await ok(200,'PATCH',teamPath(f,a),f.owner,{name:'Cedar',parent_team_id:b.id})).team;
  team(x); fields(x, { id:a.id, name:'Cedar', parent_team_id:b.id });
});
teams(1, 'DELETE ... teams/{teamId} — 204', async () => {
  const f = await tenant(), a = await makeTeam(f,'Aster'); await ok(204,'DELETE',teamPath(f,a),f.owner); eq(await list(f.o + '/teams',f.owner,team),[]);
});
teams(1, '201 {team_id, user, role} ... paginated list of {user, role}', async () => {
  const f = await tenant(), a = await makeTeam(f,'Aster'), p = await person(); await addMember(f,p);
  await joinTeam(f,a,p,'lead'); const xs = await list(teamPath(f,a) + '/members',p,x => member(x,['lead','member']));
  eq(xs.map(x => [x.user.id,x.role]),[[p.id,'lead']]);
  await ok(204,'DELETE',teamPath(f,a) + '/members/' + pathId(p.id),f.owner);
  eq(await list(teamPath(f,a) + '/members',p,member),[]);
});
teams(3, 'A user must already be an org member to join a team. Otherwise 404', async () => {
  const f = await tenant(), a = await makeTeam(f,'Aster'), p = await person();
  await bad(404,'not_found','POST',teamPath(f,a) + '/members',f.owner,{user_id:p.id,role:'member'});
});
teams(3, 'Org staff who belong to no team keep their current access to every event', async () => {
  const f = await tenant(), p = await person(); await addMember(f,p); const a = await makeTeam(f,'Aster');
  for (const extra of [{},{team_id:a.id}]) {
    const e = await makeEvent(f,extra,p); await makeType(e,{},p); await publish(e,p); await detail(e,false,p);
    await bad(403,'forbidden','POST',e.e + '/cancel',p);
  }
  await bad(403,'forbidden','GET',f.o + '/ledger',p);
});
teams(3, 'Access never flows up or sideways ... event lists ... filtered by the same rule', async () => {
  const f = await tenant(), p = await person(); await addMember(f,p);
  const root = await makeTeam(f,'Meadow'), left = await makeTeam(f,'Reeds',root), right = await makeTeam(f,'Moss',root), child = await makeTeam(f,'Brook',left);
  await joinTeam(f,left,p);
  const visible = [];
  for (const [t,allowed] of [[root,false],[left,true],[right,false],[child,true],[null,true]]) {
    const e = await makeEvent(f,{team_id:t?.id ?? null});
    if (allowed) { await detail(e,false,p); visible.push(e.ev.id); }
    else {
      await bad(404,'not_found','GET',e.e,p); await bad(404,'not_found','GET',e.e + '/attendees',p);
      await bad(404,'not_found','GET',e.e + '/promo-codes',p); await bad(404,'not_found','GET',e.e + '/attendees.csv',p);
    }
  }
  eq(ids(await list(f.o + '/events',p,event)),visible);
});
teams(4, 'Only org owners can create root teams ... lead ... can create child teams', async () => {
  const f = await tenant(), p = await person(), a = await makeTeam(f,'Aster'); await addMember(f,p); await joinTeam(f,a,p,'lead');
  await bad(403,'forbidden','POST',f.o + '/teams',p,{name:'Forbidden root'}); const b = await makeTeam(f,'Birch',a,p); await makeTeam(f,'Cedar',b,p);
});
teams(4, 'Only an org owner can add a user to their first team, or remove a user from their last team', async () => {
  const f = await tenant(), a = await makeTeam(f,'Meadow'), b = await makeTeam(f,'Reeds',a), p = await person(), lead = await person();
  await addMember(f,lead); await addMember(f,p); await joinTeam(f,a,lead,'lead');
  await bad(403,'forbidden','POST',teamPath(f,b) + '/members',lead,{user_id:p.id,role:'member'});
  await joinTeam(f,a,p); await joinTeam(f,b,p,'member',lead); await ok(204,'DELETE',teamPath(f,a) + '/members/' + pathId(p.id),lead);
  await bad(403,'forbidden','DELETE',teamPath(f,b) + '/members/' + pathId(p.id),lead);
});
teams(4, 'Adding someone already in that team returns 409 ... removing someone who isn’t in it returns 404', async () => {
  const f = await tenant(), a = await makeTeam(f,'Aster'), p = await person(); await addMember(f,p); await joinTeam(f,a,p);
  await bad(409,'already_member','POST',teamPath(f,a) + '/members',f.owner,{user_id:p.id,role:'lead'});
  await ok(204,'DELETE',teamPath(f,a) + '/members/' + pathId(p.id),f.owner);
  await bad(404,'not_found','DELETE',teamPath(f,a) + '/members/' + pathId(p.id),f.owner);
});
teams(5, 'team_id must be a team of the same org, otherwise 404', async () => {
  const f = await tenant(), other = await organization(f.owner), a = await makeTeam(other,'Elsewhere');
  await bad(404,'not_found','POST',f.o + '/events',f.owner,{...eventInput(),team_id:a.id});
});
teams(5, 'leading the event’s current team and the new team', async () => {
  const f = await tenant(), root = await makeTeam(f,'Root'), child = await makeTeam(f,'Child',root), p = await person();
  await addMember(f,p); await joinTeam(f,root,p,'lead'); const e = await makeEvent(f,{team_id:root.id},p);
  const x = (await ok(200,'PATCH',e.e,p,{team_id:child.id})).event; event(x); eq(x.team_id,child.id);
  await bad(403,'forbidden','PATCH',e.e,p,{team_id:null});
});
teams(6, 'A lead can refund ... ledger ... only contains entries for events they lead', async () => {
  const f = await sale(), a = await makeTeam(f,'Aster'), p = await person(); await addMember(f,p); await joinTeam(f,a,p,'lead');
  await paid(f); const e = await makeEvent(f,{team_id:a.id}), t = await makeType(e); await publish(e);
  const scoped = {...e,t,buyer:f.buyer,orders:e.public + '/orders'}, x = await paid(scoped);
  await refund(scoped,x,x.tickets,uid(),p);
  const l = await getLedger(f,'',p); eq(l.items.map(i => i.type),['payment','refund']); fields(l.summary,{...zeroSummary,gross_cents:425,refunded_cents:425});
});
teams(6, 'the lead only sees and deletes their own webhooks', async () => {
  const f = await tenant(), a = await makeTeam(f,'Reeds'), p = await person(); await addMember(f,p); await joinTeam(f,a,p,'lead');
  const ownerHook = await makeHook(f), leadHook = await makeHook(f,p);
  eq(ids(await list(f.o + '/webhooks',p,webhook)),[leadHook.webhook.id]);
  await bad(404,'not_found','DELETE',hookPath(f,ownerHook),p);
  await ok(204,'DELETE',hookPath(f,leadHook),p);
});
teams(7, 'Teams nest up to 5 levels deep', async () => {
  const f = await tenant(); let parent;
  for (let level = 1; level <= 5; level++) parent = await makeTeam(f,'Level ' + level,parent);
  await bad(400,'team_too_deep','POST',f.o + '/teams',f.owner,{name:'Six',parent_team_id:parent.id});
  const tree = await makeTeam(f,'Willow'); await makeTeam(f,'Leaf',tree);
  await bad(400,'team_too_deep','PATCH',teamPath(f,tree),f.owner,{parent_team_id:parent.id});
});
teams(7, 'Setting a parent that is the team itself or one of its descendants', async () => {
  const f = await tenant(), a = await makeTeam(f,'Aster'), b = await makeTeam(f,'Birch',a);
  for (const parent of [a,b]) await bad(400,'team_cycle','PATCH',teamPath(f,a),f.owner,{parent_team_id:parent.id});
});
teams(7, 'Deleting a team with child teams or events returns 409', async () => {
  const f = await tenant(), a = await makeTeam(f,'Aster'), b = await makeTeam(f,'Birch',a); await makeEvent(f,{team_id:b.id});
  for (const t of [a,b]) await bad(409,'team_not_empty','DELETE',teamPath(f,t),f.owner);
});

const withPromo = (f, code, n = 1) => ({...basket(f,n),promo_code:code});
promos('Responses also include id, redemptions ... and created_at', async () => {
  const f = await sale(), p = await makePromo(f,{ticket_type_ids:[f.t.id],max_redemptions:4,starts_at:'2020-01-01T00:00:00Z',ends_at:future + '-05-01T00:00:00Z'});
  const xs = await list(promoPath(f),f.owner,promo); eq(xs.length,1); promo(xs[0]);
  for (const k of ['id','code','discount_type','discount_value','max_redemptions','ticket_type_ids','active','redemptions']) eq(xs[0][k],p[k],k);
  for (const k of ['starts_at','ends_at','created_at']) eq(Date.parse(xs[0][k]),Date.parse(p[k]),k);
  const y = (await ok(200,'PATCH',promoPath(f) + '/' + pathId(p.id),f.owner,{max_redemptions:7,active:false,ends_at:future + '-05-20T00:00:00Z'})).promo_code;
  promo(y); fields(y,{id:p.id,max_redemptions:7,active:false}); eq(Date.parse(y.ends_at),Date.parse(future + '-05-20T00:00:00Z'));
});
promos('Matched without regard to case ... unique within the event', async () => {
  const f = await sale(), p = await makePromo(f);
  await bad(409,'promo_code_taken','POST',promoPath(f),f.owner,{code:p.code.toLowerCase(),discount_type:'amount',discount_value:1});
  eq((await buy(f,withPromo(f,p.code.toLowerCase()))).order.discount_cents,106);
});
promos('Only max_redemptions, ends_at and active can change. Any other field returns 400', async () => {
  const f = await sale(), p = await makePromo(f), other = await makeType(await makeEvent(f));
  await bad(400,'validation_error','PATCH',promoPath(f) + '/' + pathId(p.id),f.owner,{discount_value:3});
  const valid = {code:'WIND',discount_type:'percent',discount_value:25};
  for (const extra of [{code:'abc'},{code:'*oops'},{code:'A'.repeat(33)},{discount_value:101},{discount_value:0},{discount_value:2.5},{max_redemptions:0},
    {ticket_type_ids:[other.id]},{starts_at:'2031-01-02T00:00:00Z',ends_at:'2031-01-01T00:00:00Z'}])
    await bad(400,'validation_error','POST',promoPath(f),f.owner,{...valid,...extra});
});
promos('All four cases use the same message', async () => {
  const f = await sale(), t = await makeType(f,{name:'Other'});
  const off = await makePromo(f,{code:'OFFLINE',active:false}), ended = await makePromo(f,{code:'PAST',ends_at:'2020-01-01T00:00:00Z'});
  const restricted = await makePromo(f,{code:'OTHER',ticket_type_ids:[t.id]});
  const messages = [];
  for (const code of ['UNKNOWN',off.code,ended.code,restricted.code])
    messages.push(await bad(400,'invalid_promo_code','POST',f.orders,f.buyer,withPromo(f,code),keyHeader(uid())));
  eq(new Set(messages).size,1,'indistinguishable messages');
});
promos('Each user can redeem a given code only once ... redemption is released', async () => {
  const f = await sale(), p = await makePromo(f), body = withPromo(f,p.code,2);
  const count = async () => (await list(promoPath(f),f.owner,promo))[0].redemptions;
  const x = await buy(f,body); eq(await count(),1);
  await bad(409,'promo_code_already_used','POST',f.orders,f.buyer,body,keyHeader(uid()));
  await cancel(f,x); eq(await count(),0); const y = await pay(f,await buy(f,body),f.buyer,2); await refund(f,y,y.tickets); eq(await count(),1);
  await bad(409,'promo_code_already_used','POST',f.orders,f.buyer,body,keyHeader(uid()));
});
promos('max_redemptions must never be exceeded ... max_redemptions_below_used', async () => {
  const f = await sale(), p = await makePromo(f,{max_redemptions:2});
  const buyers = [f.buyer,f.owner,await person()];
  const rs = await Promise.all(buyers.map(who => request('POST',f.orders,who,withPromo(f,p.code),keyHeader(uid()))));
  eq(rs.map(r => r.status).sort(),[201,201,409]); for (const r of rs) if (r.status === 201) bundle(response(r,201)); else errorResponse(r,409,'promo_code_exhausted');
  await bad(409,'max_redemptions_below_used','PATCH',promoPath(f) + '/' + pathId(p.id),f.owner,{max_redemptions:1});
});
promos('The promo code is part of the body for idempotency', async () => {
  const f = await sale(), p = await makePromo(f), q = await makePromo(f,{code:'WIND'}), key = uid(), plain = uid();
  const x = await buy(f,withPromo(f,p.code),f.buyer,key); eq(await buy(f,withPromo(f,p.code),f.buyer,key),x);
  await bad(409,'idempotency_conflict','POST',f.orders,f.buyer,withPromo(f,q.code),keyHeader(key));
  await buy(f,basket(f),f.buyer,plain); await bad(409,'idempotency_conflict','POST',f.orders,f.buyer,withPromo(f,q.code),keyHeader(plain));
  eq((await list(promoPath(f),f.owner,promo)).find(i => i.id === p.id)?.redemptions,1);
});
fees('rounded to the nearest cent, with halves rounded up', async () => {
  // 101 - floor(101 * 2%) + 5 = 104; 104 * 6.25% = 6.5 -> 7 per ticket.
  const f = await sale({price_cents:101,fee_cents:5},{tax_rate_bps:625});
  const p = await makePromo(f,{discount_value:2}), x = await buy(f,withPromo(f,p.code,2));
  const totals = {subtotal_cents:202,discount_cents:4,fees_cents:10,tax_cents:14,total_cents:222};
  fields(x.order,totals); const d = await detail(f); eq(d.event.tax_rate_bps,625); eq(d.ticket_types[0].fee_cents,5);
  const t = (await ok(200,'PATCH',f.types + '/' + pathId(f.t.id),f.owner,{price_cents:250,fee_cents:20})).ticket_type; tt(t); fields(t,{price_cents:250,fee_cents:20});
  const e = (await ok(200,'PATCH',f.e,f.owner,{tax_rate_bps:1000})).event; event(e); eq(e.tax_rate_bps,1000);
  const y = await pay(f,x,f.buyer,2); fields(y.order,totals); y.tickets.forEach(t => fields(t,{price_paid_cents:99,fee_cents:5,tax_cents:7}));
  await refund(f,y,[y.tickets[0]]); const l = await getLedger(f); fields(l.summary,{gross_cents:222,refunded_cents:106,net_cents:116,fees_cents:10,tax_cents:7});
});
fees('min(discount_value, price_cents) ... only applies to tickets of eligible ticket types', async () => {
  const f = await sale({price_cents:10,fee_cents:7}), t = await makeType(f,{name:'Other',price_cents:8});
  const p = await makePromo(f,{discount_type:'amount',discount_value:30,ticket_type_ids:[f.t.id]});
  const x = await buy(f,{items:[line(f),line({t})],promo_code:p.code}); fields(x.order,{subtotal_cents:18,discount_cents:10,fees_cents:7,tax_cents:0,total_cents:15});
});
fees('A ticket with price 0 but a fee is not free', async () => {
  const f = await sale({price_cents:0,fee_cents:15}); const x = await buy(f); fields(x.order,{status:'pending',subtotal_cents:0,total_cents:15}); eq(x.tickets,[]);
});
fees('Cancelling an event refunds everything paid, fees included', async () => {
  const f = await sale({price_cents:100,fee_cents:20},{tax_rate_bps:1000}), x = await paid(f,2), pending = await buy(f);
  await ok(200,...scan(f,x.tickets[0])); await ok(200,'POST',f.e + '/cancel',f.owner);
  const y = await getOrder(x,f.buyer); eq(y.order.status,'refunded'); y.tickets.forEach(t => fields(t,{status:'void',refunded_cents:132}));
  eq((await getOrder(pending,f.buyer)).order.status,'cancelled'); fields((await getLedger(f)).summary,{...zeroSummary,gross_cents:264,refunded_cents:264});
});
fees('Integer from 0 to 100,000,000 ... Integer from 0 to 2,500', async () => {
  const f = await sale();
  for (const fee_cents of [-1,0.5,100000001]) await bad(400,'validation_error','PATCH',f.types + '/' + pathId(f.t.id),f.owner,{fee_cents});
  for (const tax_rate_bps of [-1,0.5,2501]) await bad(400,'validation_error','PATCH',f.e,f.owner,{tax_rate_bps});
});

function seatRow(x) {
  obj(x); expect(x.label, typeof x.label === 'string' && /^[a-z0-9-]{1,10}$/i.test(x.label),'seat label','label');
  one(x.status,['available','held','sold'],'seat status');
}
async function seatMap(f) { return (await list(f.seats,null,seatRow)).map(x => [x.label,x.status]); }
seats('Sending both seats and quantity, or neither, returns 400', async () => {
  const f = await sale({seats:['A1','B2']}), input = {name:'Upper Gallery',price_cents:10};
  for (const extra of [{},{seats:['A'],quantity:1},{seats:[]},{seats:['A1','A1']},{seats:['@']},{seats:['12345678901']},
    {seats:Array.from({length:5001},(_,i) => 'A' + i)}])
    await bad(400,'validation_error','POST',f.types,f.owner,{...input,...extra});
  for (const extra of [{seats:['C1']},{quantity:2}])
    await bad(400,'validation_error','PATCH',f.types + '/' + pathId(f.t.id),f.owner,extra);
});
seats('paginated list of {label, status} in the order they were created', async () => {
  const f = await sale({seats:['z9','B-2','A1']}); eq(await seatMap(f),[['z9','available'],['B-2','available'],['A1','available']]);
  const x = await buy(f,seatBody(f,'Z9')); eq(await seatMap(f),[['z9','held'],['B-2','available'],['A1','available']]);
  eq((await detail(f)).ticket_types[0].remaining,2);
  const y = await pay(f,x); eq(y.tickets[0].seat,'z9'); eq((await seatMap(f))[0],['z9','sold']);
  const r = await exportCsv(f); eq(r[0].seat,'z9'); eq((await list(f.e + '/attendees',f.owner,ticket))[0].seat,'z9');
  await refund(f,y,y.tickets); eq((await seatMap(f))[0],['z9','available']);
  const z = await pay(f,await buy(f,seatBody(f,'B-2'))); eq((await ok(200,...scan(f,z.tickets[0]))).ticket.seat,'B-2');
});
seats('unknown label, or the same seat twice in one order returns 400', async () => {
  const f = await sale({seats:['A1','B2','C3'],max_per_order:2}), unseated = await makeType(f,{name:'Standing'});
  for (const b of [basket(f),seatBody({t:unseated},'A1'),seatBody(f,'UNKNOWN'),seatBody(f,'A1','a1'),
    {items:[seatBody(f,'A1').items[0],seatBody(f,'A1').items[0]]}]) await bad(400,'validation_error','POST',f.orders,f.buyer,b,keyHeader(uid()));
  await bad(400,'max_per_order_exceeded','POST',f.orders,f.buyer,seatBody(f,'A1','B2','C3'),keyHeader(uid()));
});
seats('For idempotency, the order of seats in a line doesn’t make a body different', async () => {
  const f = await sale({seats:['A1','B2','C3']}), key = uid(), x = await buy(f,seatBody(f,'A1','B2'),f.buyer,key);
  eq(await buy(f,seatBody(f,'B2','A1'),f.buyer,key),x);
  await bad(409,'idempotency_conflict','POST',f.orders,f.buyer,seatBody(f,'C3'),keyHeader(key));
});
seats('If any requested seat isn’t available, nothing is held', async () => {
  const f = await sale({seats:['A','B','C']});
  const rs = await Promise.all([['A','B'],['B','C']].map(labels => request('POST',f.orders,f.buyer,seatBody(f,...labels),keyHeader(uid()))));
  eq(rs.map(r => r.status).sort(),[201,409]); const wonFirst = rs[0].status === 201;
  for (const r of rs) if (r.status === 201) bundle(response(r,201)); else errorResponse(r,409,'seat_unavailable');
  eq(await seatMap(f),[['A',wonFirst ? 'held' : 'available'],['B','held'],['C',wonFirst ? 'available' : 'held']]);
});
seats('A freed seat goes to the first person in line ... rows for a seated ticket type are invalid', async () => {
  const f = await sale({seats:['Box-1']}), p = await person();
  const csv = await ok(200,'POST',importPath(f),f.owner,csvForm(csvHeader + p.email + ',Nia,Gallery'));
  eq(csv.imported,0); eq(csv.errors.length,1); eq(csv.errors[0].row,1); str(csv.errors[0].reason,'reason');
  const x = await buy(f,seatBody(f,'box-1')); await ok(201,'POST',f.wait,p); await cancel(f,x);
  const xs = await list('me/orders',p,order); eq(xs.length,1); eq(xs[0].status,'pending');
  const y = await pay(f,{order:xs[0]},p); eq(y.tickets[0].seat,'Box-1');
});

async function heldTicket(t, who) {
  const x = (await ok(200,'GET',tp(t),who)).ticket; ticket(x,'required'); eq(x.id,t.id); eq(x.holder_email.toLowerCase(),who.email.toLowerCase()); return x;
}
// Find the ticket by its documented id, independent of the unspecified nesting in me/orders.
function ticketCopies(value, id, found = []) {
  if (value && typeof value === 'object') {
    if (!Array.isArray(value) && value.id === id && 'holder_email' in value) found.push(value);
    for (const child of Object.values(value)) ticketCopies(child,id,found);
  }
  return found;
}
transfers('A transfer sets holder_email ... issues a new code ... keeps its id, its order, its seat', async () => {
  const f = await sale({seats:['C-9'],fee_cents:7},{tax_rate_bps:1100}), p = await person();
  const x = await pay(f,await buy(f,seatBody(f,'C-9'))), old = x.tickets[0]; await move(old,f.buyer,p);
  const t = await heldTicket(old,p); fields(t,{seat:'C-9',transfer_count:1,price_paid_cents:old.price_paid_cents,tax_cents:old.tax_cents,fee_cents:7});
  expect(t.code,t.code !== old.code,'rotated code','code'); await bad(404,'not_found',...scan(f,old));
  await bad(404,'not_found','GET',tp(t),f.buyer); await bad(404,'not_found','POST',tp(t) + '/transfer',f.buyer,{to_email:f.owner.email});
  eq(ids(await list('me/tickets',p,t => ticket(t,'required'))),[t.id]); eq(await list('me/tickets',f.buyer,ticket),[]);
  fields((await list(f.e + '/attendees',f.owner,ticket))[0],{id:t.id,holder_email:p.email,seat:t.seat});
  fields((await exportCsv(f))[0],{email:p.email,seat:t.seat});
  const scanned = (await ok(200,...scan(f,t))).ticket; ticket(scanned); eq(scanned.status,'checked_in');
});
transfers('without code for tickets someone else now holds. Their holder_email is shown', async () => {
  const f = await sale(), x = await paid(f,2), p = await person(), old = x.tickets[0];
  await move(old,f.buyer,p); const t = await heldTicket(old,p);
  const d = await getOrder(x,f.buyer), m = await ok(200,'GET','me/orders',f.buyer); page(m,order);
  for (const data of [d,m]) {
    const copies = ticketCopies(data,t.id); expect(copies.length,copies.length > 0,'at least one ticket with transferred id','buyer order tickets');
    copies.forEach(v => { ticket(v,'hidden'); eq(v.holder_email,p.email); });
    eq(JSON.stringify(data).includes(t.code),false,'new code leaked to previous holder');
  }
  const visible = (await getOrder(x,f.owner)).tickets.find(v => v.id === t.id); eq(visible?.code,t.code);
});
transfers('to_email must be a valid email, and different ... recipient doesn’t need an account', async () => {
  const f = await sale(), x = await paid(f), t = x.tickets[0];
  for (const email of ['no-domain',f.buyer.email.toUpperCase()]) await bad(400,'validation_error','POST',tp(t) + '/transfer',f.buyer,{to_email:email});
  await move(t,f.buyer,{email:freshEmail()});
});
transfers('A ticket can be transferred at most 3 times', async () => {
  const f = await sale(), x = await paid(f); let t = x.tickets[0], holder = f.buyer;
  for (let i = 0; i < 3; i++) { const next = await person(); t = await move(t,holder,next); holder = next; }
  await bad(409,'transfer_limit_reached','POST',tp(t) + '/transfer',holder,{to_email:f.buyer.email});
});
transfers('A void ticket returns 409 ticket_void. A checked-in ticket returns 409 ticket_checked_in', async () => {
  const f = await sale(), x = await paid(f,2), p = await person(); await move(x.tickets[0],f.buyer,p);
  await refund(f,x,[x.tickets[0]]); await ok(200,...scan(f,x.tickets[1]));
  const t = await heldTicket(x.tickets[0],p); eq(t.status,'void');
  await bad(409,'ticket_void','POST',tp(t) + '/transfer',p,{to_email:f.owner.email});
  await bad(409,'ticket_checked_in','POST',tp(x.tickets[1]) + '/transfer',f.buyer,{to_email:p.email});
});
transfers('only while the event is published and hasn’t started. Otherwise 409 transfer_closed', async () => {
  const f = await sale(), x = await paid(f);
  await ok(200,'PATCH',f.e,f.owner,{starts_at_local:'2020-01-01T10:00',ends_at_local:'2020-01-01T14:00'});
  await bad(409,'transfer_closed','POST',tp(x.tickets[0]) + '/transfer',f.buyer,{to_email:f.owner.email});
});
transfers('Two transfers of the same ticket: exactly one succeeds', async () => {
  const f = await sale(), x = await paid(f), t = x.tickets[0], a = freshEmail(), b = freshEmail();
  const rs = await Promise.all([a,b].map(to_email => request('POST',tp(t) + '/transfer',f.buyer,{to_email})));
  eq(rs.map(r => r.status).sort(),[200,404]);
  rs.forEach((r,i) => { if (r.status === 404) errorResponse(r,404,'not_found'); else {
    const v = response(r,200).ticket; ticket(v); fields(v,{id:t.id,holder_email:[a,b][i],transfer_count:1});
  } });
});
transfers('Transfer and check-in with the old code', async () => {
  const f = await sale(), x = await paid(f), t = x.tickets[0];
  const [m,s] = await Promise.all([request('POST',tp(t) + '/transfer',f.buyer,{to_email:f.owner.email}),request(...scan(f,t))]);
  if (m.status === 200) { ticket(response(m,200).ticket); errorResponse(s,404,'not_found'); }
  else { errorResponse(m,409,'ticket_checked_in'); fields(response(s,200).ticket,{id:t.id,status:'checked_in'}); }
});

// Each paginated route gets independent results for parameter rejection and for
// traversal. Small fixtures have two distinct rows with a known creation order.
const publicOrg = f => 'events?' + query({ org:f.org.slug });
const pagedRoutes = {
  'GET /api/orgs': async () => {
    const f = await tenant(), g = await organization(f.owner); return ['orgs',f.owner,org,[f.org.id,g.org.id]];
  },
  'GET /api/orgs/{orgId}/members': async () => {
    const f = await tenant(), p = await person(); await addMember(f,p); return [f.o + '/members',f.owner,member,[f.owner.id,p.id],x => x.user.id];
  },
  'GET /api/orgs/{orgId}/events': async () => {
    const f = await tenant(), a = await makeEvent(f), b = await makeEvent(f); return [f.o + '/events',f.owner,event,[a.ev.id,b.ev.id]];
  },
  'GET /api/events': async () => {
    const f = await sale(), b = await makeEvent(f); await makeType(b); await publish(b); return [publicOrg(f),null,event,[f.ev.id,b.ev.id]];
  },
  'GET /api/me/orders': async () => orderListFixture(true),
  'GET /api/orgs/{orgId}/orders': async () => orderListFixture(false),
  'GET /api/me/tickets': async () => ticketListFixture(true),
  'GET /api/orgs/{orgId}/events/{eventId}/attendees': async () => ticketListFixture(false),
  'GET /api/orgs/{orgId}/ledger': async () => {
    const f = await sale(), x = await paid(f); await refund(f,x,x.tickets);
    return [f.o + '/ledger',f.owner,x => { one(x.type,['payment','refund'],'type'); utc(x.created_at,'created_at'); integer(x.amount_cents,'amount_cents'); },['payment','refund'],x => x.type];
  },
  'GET /api/orgs/{orgId}/webhooks': async () => {
    const f = await tenant(), a = await makeHook(f,f.owner,['order.refunded']), b = await makeHook(f,f.owner,['ticket.checked_in']);
    return [f.o + '/webhooks',f.owner,webhook,[a.webhook.id,b.webhook.id]];
  },
  'GET /api/orgs/{orgId}/webhooks/{webhookId}/deliveries': async () => {
    // Two successful independent payments guarantee at least two logical
    // deliveries. There can be additional attempts, even while paging.
    const f = await sale(), h = await makeHook(f,f.owner,['order.paid']); await paid(f); await paid(f);
    return [hookPath(f,h) + '/deliveries',f.owner,attempt,null];
  },
  'GET /api/orgs/{orgId}/teams': async () => {
    const f = await tenant(), a = await makeTeam(f,'Aster'), b = await makeTeam(f,'Birch'); return [f.o + '/teams',f.owner,team,[a.id,b.id]];
  },
  'GET /api/orgs/{orgId}/teams/{teamId}/members': async () => {
    const f = await tenant(), a = await makeTeam(f,'Aster'), p = await person(); await addMember(f,p);
    await joinTeam(f,a,f.owner,'lead'); await joinTeam(f,a,p); return [teamPath(f,a) + '/members',p,x => member(x,['lead','member']),[f.owner.id,p.id],x => x.user.id];
  },
  'GET /api/orgs/{orgId}/events/{eventId}/promo-codes': async () => {
    const f = await sale(), a = await makePromo(f), b = await makePromo(f,{code:'WIND'}); return [promoPath(f),f.owner,promo,[a.id,b.id]];
  },
  'GET /api/events/{eventId}/ticket-types/{ttId}/seats': async () => {
    const f = await sale({seats:['Z9','A1']}); return [f.seats,null,seatRow,['Z9','A1'],x => x.label];
  },
};
async function orderListFixture(mine) {
  const f = await sale(), a = await buy(f), b = await buy(f);
  return [mine ? 'me/orders' : f.o + '/orders',mine ? f.buyer : f.owner,order,[a.order.id,b.order.id]];
}
async function ticketListFixture(mine) {
  const f = await sale(), a = await paid(f), b = await paid(f);
  return [mine ? 'me/tickets' : f.e + '/attendees',mine ? f.buyer : f.owner,ticket,[a.tickets[0].id,b.tickets[0].id]];
}
for (const [route, fixture] of Object.entries(pagedRoutes)) {
  check('Pagination','§2','A limit under 1, or a cursor the server didn’t issue, returns 400 — ' + route,async () => {
    const [path,who] = await fixture(), prefix = path + (path.includes('?') ? '&' : '?');
    for (const params of [{limit:0},{limit:-1},{cursor:'unissued-' + uid()}])
      await bad(400,'validation_error','GET',prefix + query(params),who);
  });
  check('Pagination','§2','Items come back oldest first — ' + route,async () => {
    const [path,who,schema,expected,key = x => x.id] = await fixture(), prefix = path + (path.includes('?') ? '&' : '?');
    const read = async params => { const x = await ok(200,'GET',prefix + query(params),who); page(x,schema); return x; };
    if (expected === null) {
      const end = Date.now() + 30000;
      while ((await read({limit:2})).items.length < 2 && Date.now() < end) await new Promise(r => setTimeout(r,250));
    }
    const first = await read({limit:1}); eq(first.items.length,1); str(first.next_cursor,'issued cursor');
    const second = await read({limit:1,cursor:first.next_cursor}); eq(second.items.length,1);
    if (expected) { eq([key(first.items[0]),key(second.items[0])],expected); eq(second.next_cursor,null); }
    else expect(second.items[0].created_at,Date.parse(first.items[0].created_at) <= Date.parse(second.items[0].created_at),'at or after first attempt','delivery order');
  });
}
check('Pagination','§2','limit= (default 50, max 100) ... A limit over 100 is treated as 100',async () => {
  const labels = Array.from({length:105},(_,i) => 'S-' + (105-i)), f = await sale({seats:labels});
  for (const [params,count] of [[{},50],[{limit:1},1],[{limit:100},100],[{limit:101},100],[{limit:1000},100]]) {
    const x = await ok(200,'GET',f.seats + '?' + query(params)); page(x,seatRow); eq(x.items.map(i => i.label),labels.slice(0,count)); str(x.next_cursor,'issued cursor');
    const y = await ok(200,'GET',f.seats + '?' + query({cursor:x.next_cursor,limit:100})); page(y,seatRow);
    eq(y.items.map(i => i.label),labels.slice(count,count+100)); if (count+100 >= labels.length) eq(y.next_cursor,null);
  }
});

auth('two owners demote each other at the same moment', async () => {
  const f = await tenant(), second = await person(); await addMember(f,second,'owner');
  const pairs = [[f.owner,second],[second,f.owner]];
  const rs = await Promise.all(pairs.map(([actor,target]) => request('PATCH',f.o + '/members/' + pathId(target.id),actor,{role:'staff'})));
  eq(rs.filter(r => r.status === 200).length,1,'successful demotions');
  for (const r of rs) {
    if (r.status === 200) member(response(r,200));
    else if (r.status === 403) errorResponse(r,403,'forbidden');
    else errorResponse(r,409,'last_owner');
  }
  const xs = await list(f.o + '/members',f.owner,member);
  eq(xs.filter(x => x.role === 'owner').length,1,'owners remaining');
});
check('Runtime and precedence','§2','Never reveal that another tenant’s resource exists',async () => {
  const a = await sale(), b = await organization(a.owner), foreign = await makeTeam(b,'Far Bank'), outsider = await person(); await addMember(b,outsider);
  const paidOrder = await paid(a), promo = await makePromo(a);
  for (const [method,path,body] of [
    ['GET',a.e],['GET',a.o + '/members'],['GET',a.o + '/teams'],['GET',a.o + '/ledger'],['GET',a.o + '/webhooks'],
    ['GET',a.e + '/attendees'],['GET',a.e + '/attendees.csv'],['GET',op(paidOrder)],
    ['POST',a.e + '/check-in',{code:paidOrder.tickets[0].code}],['GET',promoPath(a)],
    ['PATCH',promoPath(a) + '/' + pathId(promo.id),{active:false}],['PUT',a.e + '/cover',form(png,'moon.png','image/png')],
    ['POST',importPath(a),csvForm(csvHeader)],['POST',rp(a,paidOrder),refundBody(paidOrder.tickets)]])
    await bad(404,'not_found',method,path,outsider,body,keyHeader(uid()));
  await bad(404,'not_found','PATCH',teamPath(a,foreign),a.owner,{name:'Elsewhere'});
});
teams(4,'Removing a user from the org removes them from all its teams', async () => {
  const f = await tenant(), a = await makeTeam(f,'Meadow'), b = await makeTeam(f,'Brook',a), p = await person();
  await addMember(f,p); await joinTeam(f,a,p,'lead'); await joinTeam(f,b,p);
  await ok(204,'DELETE',f.o + '/members/' + pathId(p.id),f.owner);
  for (const t of [a,b]) eq(await list(teamPath(f,t) + '/members',f.owner,x => member(x,['lead','member'])),[]);
  await bad(404,'not_found','GET',f.o,p);
});
teams(4,'When a staff member leaves their last team ... they can see every event',async () => {
  const f = await tenant(), a = await makeTeam(f,'Aster'), b = await makeTeam(f,'Birch'), p = await person();
  await addMember(f,p); await joinTeam(f,a,p);
  const e = await makeEvent(f,{team_id:b.id}); await bad(404,'not_found','GET',e.e,p);
  await ok(204,'DELETE',teamPath(f,a) + '/members/' + pathId(p.id),f.owner); await detail(e,false,p);
});
promos('Omitted or empty means every ticket type of the event',async () => {
  const f = await sale(), t = await makeType(f,{name:'Balcony',price_cents:100});
  for (const [i,extra] of [{},{ticket_type_ids:[]}].entries()) {
    const p = await makePromo(f,{code:'WIND-' + i,...extra});
    for (const buyer of [f.buyer,f.owner]) {
      const x = await buy(f,{items:[line(f),line({t})],promo_code:p.code},buyer);
      fields(x.order,{discount_cents:131,subtotal_cents:525,fees_cents:0,tax_cents:0,total_cents:394});
    }
  }
});
transfers('Transfer and refund: either the ticket is void ... or the ticket is transferred and then refunded',async () => {
  const f = await sale(), x = await paid(f), t = x.tickets[0], p = await person();
  const [m,r] = await Promise.all([request('POST',tp(t) + '/transfer',f.buyer,{to_email:p.email}),
    request('POST',rp(f,x),f.owner,refundBody([t]),keyHeader(uid()))]);
  const y = response(r,201); fields(y.refund,{amount_cents:425}); order(y.order); eq(y.order.status,'refunded');
  if (m.status === 200) ticket(response(m,200).ticket); else errorResponse(m,409,'ticket_void');
  const holder = m.status === 200 ? p : f.buyer, detail = await heldTicket(t,holder);
  fields(detail,{status:'void',refunded_cents:425});
});
door('The file must be safe to open in Excel or Google Sheets',async () => {
  const f = await sale(), address = freshEmail(), formula = '=1+7';
  const x = await ok(200,'POST',importPath(f),f.owner,csvForm(csvHeader + address + ',' + formula + ',Gallery'));
  eq(x.imported,1); eq(x.errors,[]);
  const rows = await exportCsv(f); eq(rows.length,1); eq(rows[0].email,address);
  // CSV quotes are removed by a spreadsheet reader and do not neutralize a formula.
  expect(rows[0].name,rows[0].name !== formula,'name cell that does not evaluate the supplied formula','exported name');
});
check('Pagination','§2','Every list endpoint accepts ... default 50, max 100 — attendees',async () => {
  const f = await sale({quantity:120}), emails = Array.from({length:105},() => freshEmail());
  const x = await ok(200,'POST',importPath(f),f.owner,csvForm(csvHeader + emails.map(e => e + ',Nia,Gallery').join('\r\n')));
  eq(x.imported,105); eq(x.errors,[]); const basePath = f.e + '/attendees';
  for (const [suffix,n] of [['',50],['?limit=100',100],['?limit=101',100]]) {
    const a = await ok(200,'GET',basePath + suffix,f.owner);
    eq(page(a,ticket).length,n); str(a.next_cursor,'issued cursor');
    const b = await ok(200,'GET',basePath + '?' + query({cursor:a.next_cursor,limit:100}),f.owner);
    eq(page(b,ticket).length,105-n); eq(b.next_cursor,null);
    eq([...a.items,...b.items].map(t => t.holder_email).sort(),[...emails].sort(),'each imported attendee exactly once');
  }
});

finances('plus an Idempotency-Key header ... Refunds are idempotent in the same way as orders', async () => {
  const f = await sale(), x = await paid(f,2), body = refundBody([x.tickets[0]]);
  for (const key of [undefined,'','z'.repeat(256)]) {
    await bad(400,'validation_error','POST',rp(f,x),f.owner,body,keyHeader(key));
  }
  const key = uid();
  const responses = await Promise.all([1,2].map(() => request('POST',rp(f,x),f.owner,body,keyHeader(key))));
  const values = responses.map(r => response(r,201));
  eq(values[0],values[1]); eq(values[0].refund.amount_cents,425); order(values[0].order);
  eq((await getLedger(f)).items.filter(i => i.type === 'refund').length,1);
});
finances('If the ticket type’s price is 0, the order is paid instead', async () => {
  const f = await sale({price_cents:0,quantity:1}), p = await person(), x = await buy(f);
  fields(await ok(201,'POST',f.wait,p),{position:1});
  await refund(f,x,x.tickets);
  const xs = await list('me/orders',p,order); eq(xs.length,1); fields(xs[0],{status:'paid',total_cents:0,discount_cents:0});
  const ts = await list('me/tickets',p,t => ticket(t,'required')); eq(ts.length,1); fields(ts[0],{status:'valid',holder_email:p.email});
  await bad(404,'not_found','GET',f.wait + '/me',p);
});
events('Sales always close when the event starts', async () => {
  const f = await sale({quantity:1,sales_end:future + '-12-01T00:00:00Z'});
  const t = await makeType(f,{name:'Standing',quantity:20,sales_end:future + '-12-01T00:00:00Z'});
  await buy(f);
  await ok(200,'PATCH',f.e,f.owner,{starts_at_local:'2020-01-01T10:00',ends_at_local:'2020-01-01T14:00'});
  await bad(409,'sales_closed','POST',f.wait,await person());
  await bad(409,'sales_closed','POST',f.orders,f.buyer,basket({t}),keyHeader(uid()));
});

function printable(value) {
  if (value === undefined) return 'undefined';
  let s = JSON.stringify(value, (k,v) => /^(token|password|secret|card_number)$/i.test(k) ? '[redacted]' : v);
  return String(s ?? value).replace(/[\u007f-\u009f\u2028\u2029]/g,c => '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0'));
}
for (const {name,run} of checks) {
  let result;
  try { await run(); result = 'PASS ' + name; }
  catch (err) {
    const assertion = err instanceof assert.AssertionError;
    const expected = assertion ? err.expected : 'check completes successfully';
    const actual = assertion ? err.actual : (err instanceof Error ? err.name + ': ' + err.message : err);
    const label = assertion && !err.generatedMessage ? ' field=' + printable(err.message) : '';
    result = 'FAIL ' + name + label + ' expected=' + printable(expected) + ' actual=' + printable(actual);
  }
  console.log(result);
}
process.exitCode = 0;
