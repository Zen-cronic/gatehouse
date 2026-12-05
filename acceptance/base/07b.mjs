// Base spec: probes which public webhook hosts registration accepts.
// Prints results; no pass or fail.
import { req, note, mkUser, mkOrg, uniq } from './lib.mjs';
const a = await mkUser('Owner'); const org = await mkOrg(a);
const WH = `/orgs/${org.id}/webhooks`;
const made = [];
for (const url of ['https://example.com/hook', 'http://example.com/hook', 'https://example.org/hook', 'https://example.net/x', 'https://www.iana.org/x', 'https://httpbin.org/post', 'https://webhook.site/abc', 'https://8.8.8.8/hook', 'http://1.1.1.1/hook', 'https://93.184.215.14/hook', 'https://[2606:4700:4700::1111]/hook', 'https://api.github.com/x', 'https://hooks.example.com/x', 'https://receiver.test/hook', 'http://receiver:9000/hook', 'http://host.docker.internal:9000/hook', 'http://webhook-receiver/hook', 'https://example.com:8443/hook', 'https://example.com/hook?x=1#frag']) {
  const t0 = Date.now();
  const r = await req('POST', WH, { token: a.token, body: { url, events: ['order.paid'] } });
  note(url, `${r.status} ${r.json?.error?.message || 'created'} (${Date.now() - t0}ms)`);
  if (r.status === 201) made.push(r.json.webhook.id);
}
for (const id of made) await req('DELETE', `${WH}/${id}`, { token: a.token });
