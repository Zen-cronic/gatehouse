// Webhook registration: event type rules, URL shape, schemes, user names, malformed bodies.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { PUBLIC_URL, brief, listWebhooks, registerWebhook, setupOrg } from '../helpers/webhooks.mjs';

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
      { url: PUBLIC_URL },
      { url: PUBLIC_URL, events: [] },
      { url: PUBLIC_URL, events: null },
      { url: PUBLIC_URL, events: 'order.paid' },
      { url: PUBLIC_URL, events: { 0: 'order.paid' } },
      { url: PUBLIC_URL, events: 5 },
    ]);
  });

  test('D39: an unknown event type anywhere in the list: 400 validation_error', async () => {
    await rejectAll([
      { url: PUBLIC_URL, events: ['order.created'] },
      { url: PUBLIC_URL, events: ['order.paid', 'ticket.scanned'] },
      { url: PUBLIC_URL, events: ['*'] },
      { url: PUBLIC_URL, events: ['ORDER.PAID'] },
      { url: PUBLIC_URL, events: ['order.paid '] },
      { url: PUBLIC_URL, events: [''] },
      { url: PUBLIC_URL, events: [null] },
      { url: PUBLIC_URL, events: [1, 2] },
      { url: PUBLIC_URL, events: [['order.paid']] },
      { url: PUBLIC_URL, events: [{ type: 'order.paid' }] },
    ]);
  });

  test('url must be a string holding an absolute URL: 400 validation_error', async () => {
    await rejectAll([
      { events: ['order.paid'] },
      { url: null, events: ['order.paid'] },
      { url: 12345, events: ['order.paid'] },
      { url: ['https://example.com/hook'], events: ['order.paid'] },
      { url: { href: 'https://example.com/hook' }, events: ['order.paid'] },
      { url: '', events: ['order.paid'] },
      { url: 'not a url', events: ['order.paid'] },
      { url: 'example.com/hook', events: ['order.paid'] },
      { url: '/hooks/relative', events: ['order.paid'] },
      { url: '//example.com/hook', events: ['order.paid'] },
      { url: 'http://', events: ['order.paid'] },
      { url: 'https:///hook', events: ['order.paid'] },
    ]);
  });

  test('only http and https are accepted: other schemes are a 400', async () => {
    const urls = [
      'ftp://example.com/hook', 'file:///etc/passwd', 'gopher://example.com:70/_hook', 'ws://example.com/hook',
      'wss://example.com/hook', 'javascript:alert(1)', 'data:text/plain,hello', 'mailto:ops@example.com',
      'ldap://example.com/dc=example', 'dict://example.com:11211/stats', 'redis://example.com:6379/0',
      'jar:http://example.com/a.jar!/', 'unix:///var/run/docker.sock', 'httpx://example.com/hook', 'h ttp://example.com/',
    ];
    await rejectAll(urls.map((url) => ({ url, events: ['order.paid'] })));
  });

  test('D39: a URL with a user name or a password is a 400', async () => {
    const urls = [
      'https://deploy@example.com/hook', 'https://deploy:hunter@example.com/hook', 'http://:onlypass@example.com/hook',
      'https://example.org@example.com/hook', 'https://example.com%40evil@example.org/hook',
    ];
    await rejectAll(urls.map((url) => ({ url, events: ['order.paid'] })));
  });

  test('D2: an unknown field in the body: 400 validation_error', async () => {
    await rejectAll([
      { url: PUBLIC_URL, events: ['order.paid'], secret: 'chosen-by-the-caller' },
      { url: PUBLIC_URL, events: ['order.paid'], org_id: ctx.org.id },
      { url: PUBLIC_URL, events: ['order.paid'], id: 'picked' },
      { url: PUBLIC_URL, events: ['order.paid'], active: false },
    ]);
  });

  test('D6: malformed JSON, a body that is not an object, or no body: 400 validation_error', async () => {
    const path = `/api/orgs/${ctx.org.id}/webhooks`;
    const t = ctx.owner.token;
    expectError(await api('POST', path, { token: t, body: '{"url": "https://example.com", ' }), 400, 'validation_error');
    expectError(await api('POST', path, { token: t, body: '[]' }), 400, 'validation_error');
    expectError(await api('POST', path, { token: t, body: '"https://example.com/hook"' }), 400, 'validation_error');
    expectError(await api('POST', path, { token: t, body: 'null' }), 400, 'validation_error');
    expectError(await api('POST', path, { token: t }), 400, 'validation_error');
    const form = await api('POST', path, { token: t, body: 'url=https://example.com&events=order.paid', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expectError(form, 400, 'validation_error');
  });

  test('very long or odd values are a 400, never a 500', async () => {
    await rejectAll([
      { url: 'a'.repeat(200_000), events: ['order.paid'] },
      { url: PUBLIC_URL, events: ['x'.repeat(100_000)] },
      { url: PUBLIC_URL, events: Array.from({ length: 5000 }, (_, i) => `made.up.${i}`) },
      { url: 'https://exa mple.com/hook', events: ['order.paid'] },
      { url: 'https://example.com:99999/hook', events: ['order.paid'] },
      { url: 'https://[not-an-address]/hook', events: ['order.paid'] },
      { url: 'http://\u0000/hook', events: ['order.paid'] },
    ]);
  });

  test('D6: a JSON body over 1 MB: 413 payload_too_large', async () => {
    const res = await post({ url: `https://example.com/${'p'.repeat(1_100_000)}`, events: ['order.paid'] });
    expectError(res, 413, 'payload_too_large');
  });

  test('nothing was stored by any refused request', async () => {
    const res = await listWebhooks(ctx.owner.token, ctx.org.id);
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.items.length, 0, 'a refused request stored a webhook');
  });

  test('a valid request still works after all of the above', async () => {
    const own = await setupOrg();
    const res = await registerWebhook(own.owner.token, own.org.id, PUBLIC_URL, ['order.paid']);
    assert.equal(res.status, 201, brief(res));
  });
});
