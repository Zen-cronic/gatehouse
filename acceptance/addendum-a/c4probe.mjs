// Addendum A: probes lead webhook create, list and delete.
// Prints statuses; no pass or fail.
import { api, loadState } from './lib.mjs';
const S = loadState('state'); const O = `/orgs/${S.org}`; const T = (k) => S.users[k].token;
let r = await api('POST', `${O}/webhooks`, { token: T('lm'), body: { url: 'https://j2-tester-nonexistent.invalid/hook', events: ['ticket.checked_in'] } });
console.log(r.status);
if (r.status === 201) { const d = await api('DELETE', `${O}/webhooks/${r.json.webhook.id}`, { token: T('lm') }); console.log('del', d.status); }
r = await api('GET', `${O}/webhooks`, { token: T('lm') }); console.log(r.status, r.text);
r = await api('GET', `${O}/webhooks`, { token: T('own') }); console.log(r.status, r.text);
