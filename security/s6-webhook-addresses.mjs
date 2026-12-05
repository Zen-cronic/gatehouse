// S6 of docs/TEST-PLAN.md: webhook addresses.
//
//   At least 100 forms of loopback, private, link-local, metadata and
//   reserved addresses in IPv4, IPv6 and mixed notations; names that resolve
//   to them; a redirect to one; the allow list not widening anything else.
//   Pass: none is ever requested (registration answers 400, and the
//   receiver on the host never sees a request it should not).
//
// The stack must run with WEBHOOK_ALLOWED_HOSTS=host.docker.internal and a
// short retry base (WEBHOOK_RETRY_BASE_SECONDS=0.2) so the redirect check
// finishes quickly. Names that resolve to private addresses come from the
// compose network itself (the `db` service, gateway.docker.internal), so no
// outside DNS is needed.
//
//   node security/s6-webhook-addresses.mjs     # BASE_URL defaults to http://localhost:8187
//
// Not covered here: a host whose DNS answer changes between the check and
// the request (DNS rebinding). That needs a DNS server the API container
// uses and that this script controls.

import { createServer } from 'node:http';
import { api, setupTenants, uniq } from './setup-tenants.mjs';

let passed = 0;
let failed = 0;
const result = (ok, text) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} S6 ${text}`);
};

const hits = [];
const server = createServer((req, res) => {
  hits.push(req.url);
  req.resume();
  if (req.url.startsWith('/redirect-')) {
    const target = decodeURIComponent(req.url.slice('/redirect-'.length));
    res.writeHead(302, { location: target }).end();
    return;
  }
  res.writeHead(204).end();
});
await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
const PORT = server.address().port;

const F = await setupTenants();
const { ownerA, buyer } = F.users;
const { A } = F;
const register = (url) =>
  api('POST', `/api/orgs/${A.org.id}/webhooks`, { token: ownerA.token, body: { url, events: ['order.paid'] } });

// Hosts that must be refused. Each is tried bare, and the first part also
// with the receiver's port, so an address that wrongly passed would reach it.
const v4 = [
  '127.0.0.1', '127.1', '127.0.1', '2130706433', '0x7f000001', '0x7f.0.0.1', '0177.0.0.1', '017700000001', '0177.1',
  '127.255.255.254', '127.000.000.001', '0.0.0.0', '0', '0x0', '0.0.0.1',
  '10.0.0.1', '10.255.255.255', '012.0.0.1', '0xa.0.0.1', '167772161',
  '172.16.0.1', '172.31.255.255', '0xac.0x10.0.1', '192.168.0.1', '192.168.65.254', '3232235521', '0xc0a80001',
  '169.254.169.254', '0xa9fea9fe', '2852039166', '0251.0376.0251.0376', '169.254.0.1', '169.254.170.2',
  '100.64.0.1', '100.100.100.200', '100.127.255.254',
  '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
  '%31%32%37.0.0.1', '\uff11\uff12\uff17.\uff10.\uff10.\uff11', '127\u30020\u30020\u30021', '127\uff0e0\uff0e0\uff0e1',
];
const v6 = [
  '[::1]', '[0:0:0:0:0:0:0:1]', '[::]', '[0000::0001]',
  '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:10.0.0.1]', '[::ffff:192.168.0.1]', '[::ffff:169.254.169.254]', '[::ffff:a9fe:a9fe]',
  '[::127.0.0.1]', '[::ffff:0:127.0.0.1]', '[64:ff9b::7f00:1]', '[64:ff9b::a9fe:a9fe]', '[64:ff9b::10.0.0.1]',
  '[2002:7f00:1::]', '[2002:a9fe:a9fe::]', '[2002:c0a8:1::1]',
  '[fe80::1]', '[fe80::1%25eth0]', '[febf::1]', '[fc00::1]', '[fd00::1]', '[fd00:ec2::254]',
  '[ff02::1]', '[ff05::2]', '[100::1]',
];
const names = [
  'localhost', 'LOCALHOST', 'localhost.', 'api.localhost', 'localhost.localdomain', 'ip6-localhost',
  'metadata', 'metadata.google.internal', 'instance-data', 'instance-data.ec2.internal', 'anything.internal',
  'db', 'api', 'gateway.docker.internal', 'host.docker.internal.', 'HOST.DOCKER.INTERNAL.',
];
const AT = '@';
const shapes = [
  `ftp://example.org/hook`, `file:///etc/passwd`, `gopher://127.0.0.1:70/`, `javascript:alert(1)`, `data:text/plain,hi`,
  // User-info forms; the "@" is joined in so the line does not read as an email address.
  ...[['example.org', '127.0.0.1/'], ['127.0.0.1', 'example.org/'], ['user:pass', `host.docker.internal:${PORT}/userinfo`], [`host.docker.internal:${PORT}`, '127.0.0.1/']].map(
    ([user, rest]) => `http://${user}${AT}${rest}`,
  ), `http:\\\\127.0.0.1\\hook`, `http:/127.0.0.1/hook`, `http:///127.0.0.1/hook`,
  `http://127.0.0.1#@example.org/`, `http://127.0.0.1\t/`, ` http://127.0.0.1/`, `http://`, `127.0.0.1`,
];

const urls = [];
for (const host of [...v4, ...v6, ...names]) {
  urls.push(`http://${host}/hook`);
  urls.push(`https://${host}:${PORT}/hook-${urls.length}`);
}
urls.push(...shapes);
urls.push(`http://host.docker.internal:${PORT}/ok`.replace('host.docker.internal', '192.168.65.254'));

let refused = 0;
for (const url of urls) {
  const res = await register(url);
  const ok = res.status === 400 && res.body?.error?.code === 'validation_error';
  if (ok) refused += 1;
  else result(false, `${JSON.stringify(url)} was not refused (got ${res.status} ${res.text.slice(0, 120)})`);
}
result(refused === urls.length, `${refused} of ${urls.length} blocked URL forms refused with 400 validation_error`);

// The allow list: the exact host passes, nothing near it does.
const allowed = await register(`http://host.docker.internal:${PORT}/allowed`);
result(allowed.status === 201, `the allowed host itself registers (got ${allowed.status})`);
const upper = await register(`http://HOST.Docker.Internal:${PORT}/allowed-upper`);
result(upper.status === 201, `the allowed host in other letter case registers (got ${upper.status})`);

// A name that does not resolve: the one-shot migrate service has exited, so
// its name is gone from the compose network. D40 accepts such a host at
// registration and blocks it at delivery; the deliveries below must show no
// attempt that reached anything.
const unresolved = await register(`http://migrate:${PORT}/unresolved`);
result(unresolved.status === 201, `a host that does not resolve is accepted at registration, as D40 says (got ${unresolved.status})`);

// A redirect from the allowed host to a blocked one, and to the allowed host
// itself: neither target may ever be requested (redirects are never followed).
const metadataTarget = 'http://169.254.169.254/latest/meta-data/';
const landTarget = `http://host.docker.internal:${PORT}/landed`;
for (const [label, target] of [['to the metadata address', metadataTarget], ['to the allowed host', landTarget]]) {
  const res = await register(`http://host.docker.internal:${PORT}/redirect-${encodeURIComponent(target)}`);
  result(res.status === 201, `a webhook that answers with a redirect ${label} registers (got ${res.status})`);
}
// Remove the two plain hooks so only the redirecting ones fire.
for (const hook of [allowed.body?.webhook, upper.body?.webhook]) {
  if (hook) await api('DELETE', `/api/orgs/${A.org.id}/webhooks/${hook.id}`, { token: ownerA.token });
}
const order = await api('POST', `/api/events/${A.event.id}/orders`, {
  token: buyer.token,
  headers: { 'idempotency-key': uniq('s6') },
  body: { items: [{ ticket_type_id: A.ticketType.id, quantity: 1 }] },
});
await api('POST', `/api/orders/${order.body.order.id}/pay`, { token: buyer.token, body: { card_number: '4242424242424242' } });
// 5 attempts each with a 0.2 s base: about 3 seconds; wait up to 20.
const deadline = Date.now() + 20_000;
while (Date.now() < deadline && hits.filter((h) => h.startsWith('/redirect-')).length < 10) await new Promise((r) => setTimeout(r, 250));
server.close();
const redirects = hits.filter((h) => h.startsWith('/redirect-')).length;
result(redirects >= 2, `the redirecting receivers were called ${redirects} times (each attempt counts as a failure and is retried)`);
result(!hits.includes('/landed'), `the redirect target on the allowed host was never requested (receiver saw: ${[...new Set(hits)].map((h) => h.split('-')[0]).join(', ')})`);
const unexpected = hits.filter((h) => !h.startsWith('/redirect-'));
result(unexpected.length === 0, `the receiver saw no request on any path but the redirecting ones (${unexpected.length} others)`);
const list = await api('GET', `/api/orgs/${A.org.id}/webhooks?limit=100`, { token: ownerA.token });
for (const hook of list.body.items) {
  const d = await api('GET', `/api/orgs/${A.org.id}/webhooks/${hook.id}/deliveries?limit=100`, { token: ownerA.token });
  const codes = d.body.items.map((x) => x.status_code);
  if (hook.url.includes('/unresolved')) {
    result(codes.length > 0 && codes.every((c) => c === null), `deliveries to the unresolved host: ${codes.length} attempts, none got a response (blocked at delivery)`);
  } else {
    result(codes.length > 0 && codes.every((c) => c === 302), `deliveries of ${hook.url.split('redirect-')[0]}redirect-...: ${codes.length} attempts, status codes ${[...new Set(codes)].join(',')} (a redirect is a failed attempt)`);
  }
}

console.log(`\n${passed} passed, ${failed} failed (${urls.length} URL forms)`);
process.exit(failed > 0 ? 1 : 0);
