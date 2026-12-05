// Webhook registration: event type rules, URL shape, schemes, user names, malformed bodies.
// Hosts are under the reserved .invalid domain, so every 400 here comes from the rule
// under test and never from how this machine resolves a name.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { HOOK_URL, brief, listWebhooks, registerWebhook, setupOrg } from '../helpers/webhooks.mjs';

describe('webhook registration: validation', () => {
  let ctx;
  const post = (body) => api('POST', `/api/orgs/${ctx.org.id}/webhooks`, { token: ctx.owner.token, body });
  const rejectAll = async (bodies) => {
    for (const body of bodies) {
      const res = await post(body);
      try {
        expectError(res, 400, 'validation_error');
      } catch (err) {
        err.message = `${JSON.stringify(body).slice(0, 120)}: ${err.message}`;
        throw err;
      }
    }
  };

  before(async () => {
    ctx = await setupOrg();
  });

  test('D39: events must be a non-empty list: 400 validation_error', async () => {
    await rejectAll([
      { url: HOOK_URL },
      { url: HOOK_URL, events: [] },
      { url: HOOK_URL, events: null },
      { url: HOOK_URL, events: 'order.paid' },
      { url: HOOK_URL, events: { 0: 'order.paid' } },
      { url: HOOK_URL, events: 5 },
    ]);
  });

  test('D39: an unknown event type anywhere in the list: 400 validation_error', async () => {
    await rejectAll([
      { url: HOOK_URL, events: ['order.created'] },
      { url: HOOK_URL, events: ['order.paid', 'ticket.scanned'] },
      { url: HOOK_URL, events: ['*'] },
      { url: HOOK_URL, events: ['ORDER.PAID'] },
      { url: HOOK_URL, events: ['order.paid '] },
      { url: HOOK_URL, events: [''] },
      { url: HOOK_URL, events: [null] },
      { url: HOOK_URL, events: [1, 2] },
      { url: HOOK_URL, events: [['order.paid']] },
      { url: HOOK_URL, events: [{ type: 'order.paid' }] },
    ]);
  });

  test('url must be a string holding an absolute URL: 400 validation_error', async () => {
    await rejectAll([
      { events: ['order.paid'] },
      { url: null, events: ['order.paid'] },
      { url: 12345, events: ['order.paid'] },
      { url: ['https://hook.invalid/hook'], events: ['order.paid'] },
      { url: { href: 'https://hook.invalid/hook' }, events: ['order.paid'] },
      { url: '', events: ['order.paid'] },
      { url: 'not a url', events: ['order.paid'] },
      { url: 'hook.invalid/hook', events: ['order.paid'] },
      { url: '/hooks/relative', events: ['order.paid'] },
      { url: '//hook.invalid/hook', events: ['order.paid'] },
      { url: 'http://', events: ['order.paid'] },
      { url: 'https:///hook', events: ['order.paid'] },
    ]);
  });

  test('only http and https are accepted: other schemes are a 400', async () => {
    const urls = [
      'ftp://hook.invalid/hook', 'file:///etc/passwd', 'gopher://hook.invalid:70/_hook', 'ws://hook.invalid/hook',
      'wss://hook.invalid/hook', 'javascript:alert(1)', 'data:text/plain,hello', 'mailto:ops@example.com',
      'ldap://hook.invalid/dc=example', 'dict://hook.invalid:11211/stats', 'redis://hook.invalid:6379/0',
      'jar:http://hook.invalid/a.jar!/', 'unix:///var/run/docker.sock', 'httpx://hook.invalid/hook', 'h ttp://hook.invalid/',
    ];
    await rejectAll(urls.map((url) => ({ url, events: ['order.paid'] })));
  });

  test('D39: a URL with a user name or a password is a 400', async () => {
    // The user part and the host are joined here so the source holds nothing shaped like an email address.
    const withUser = (scheme, user, host) => `${scheme}://${user}@${host}/hook`;
    const urls = [
      withUser('https', 'deploy', 'hook.invalid'), withUser('https', 'deploy:hunter', 'hook.invalid'),
      withUser('http', ':onlypass', 'hook.invalid'), withUser('https', 'alt.invalid', 'hook.invalid'),
      withUser('https', 'hook.invalid%40evil', 'alt.invalid'),
    ];
    await rejectAll(urls.map((url) => ({ url, events: ['order.paid'] })));
  });

  test('D2: an unknown field in the body: 400 validation_error', async () => {
    await rejectAll([
      { url: HOOK_URL, events: ['order.paid'], secret: 'chosen-by-the-caller' },
      { url: HOOK_URL, events: ['order.paid'], org_id: ctx.org.id },
      { url: HOOK_URL, events: ['order.paid'], id: 'picked' },
      { url: HOOK_URL, events: ['order.paid'], active: false },
    ]);
  });

  test('D6: malformed JSON, a body that is not an object, or no body: 400 validation_error', async () => {
    const path = `/api/orgs/${ctx.org.id}/webhooks`;
    const t = ctx.owner.token;
    expectError(await api('POST', path, { token: t, body: '{"url": "https://hook.invalid", ' }), 400, 'validation_error');
    expectError(await api('POST', path, { token: t, body: '[]' }), 400, 'validation_error');
    expectError(await api('POST', path, { token: t, body: '"https://hook.invalid/hook"' }), 400, 'validation_error');
    expectError(await api('POST', path, { token: t, body: 'null' }), 400, 'validation_error');
    expectError(await api('POST', path, { token: t }), 400, 'validation_error');
    const form = await api('POST', path, { token: t, body: 'url=https://hook.invalid&events=order.paid', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expectError(form, 400, 'validation_error');
  });

  test('very long or odd values are a 400, never a 500', async () => {
    await rejectAll([
      { url: 'a'.repeat(200_000), events: ['order.paid'] },
      { url: HOOK_URL, events: ['x'.repeat(100_000)] },
      { url: HOOK_URL, events: Array.from({ length: 5000 }, (_, i) => `made.up.${i}`) },
      { url: 'https://exa mple.com/hook', events: ['order.paid'] },
      { url: 'https://hook.invalid:99999/hook', events: ['order.paid'] },
      { url: 'https://[not-an-address]/hook', events: ['order.paid'] },
      { url: 'http://\u0000/hook', events: ['order.paid'] },
    ]);
  });

  test('D6: a JSON body over 1 MB: 413 payload_too_large', async () => {
    const res = await post({ url: `https://hook.invalid/${'p'.repeat(1_100_000)}`, events: ['order.paid'] });
    expectError(res, 413, 'payload_too_large');
  });

  test('nothing was stored by any refused request', async () => {
    const res = await listWebhooks(ctx.owner.token, ctx.org.id);
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.items.length, 0, 'a refused request stored a webhook');
  });

  test('a valid request still works after all of the above', async () => {
    const own = await setupOrg();
    const res = await registerWebhook(own.owner.token, own.org.id, HOOK_URL, ['order.paid']);
    assert.equal(res.status, 201, brief(res));
  });
});
