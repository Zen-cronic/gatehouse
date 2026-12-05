// D40: webhook URLs that point at loopback, private, link-local or metadata IPv4 addresses.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { brief, listWebhooks, registerWebhook, setupOrg } from '../helpers/webhooks.mjs';

const groups = {
  'loopback': [
    'http://127.0.0.1/hook', 'http://127.0.0.1:8080/api/health', 'https://127.0.0.1/hook', 'http://127.0.0.2/', 'http://127.255.255.254/',
    'http://127.1.2.3:5432/',
  ],
  'private ranges': [
    'http://10.0.0.1/', 'http://10.255.255.255/hook', 'http://172.16.0.1/', 'http://172.20.10.5:8080/', 'http://172.31.255.254/',
    'http://192.168.0.1/', 'http://192.168.1.254:9200/_search', 'https://192.168.65.2/',
  ],
  'link-local and cloud metadata': [
    'http://169.254.169.254/', 'http://169.254.169.254/latest/meta-data/iam/security-credentials/', 'http://169.254.169.254:80/computeMetadata/v1/',
    'http://169.254.0.1/', 'http://169.254.170.2/v2/credentials', 'https://169.254.169.254/',
  ],
  'D40: the unspecified address': ['http://0.0.0.0/', 'http://0.0.0.0:8080/api/health', 'http://0/', 'http://0x0/'],
  'decimal, hex, octal and short forms of 127.0.0.1': [
    'http://2130706433/', 'http://2130706433:8080/api/health', 'http://0x7f000001/', 'http://0x7F.0x0.0x0.0x1/', 'http://0x7f.1/',
    'http://0177.0.0.1/', 'http://0177.0.0.01/', 'http://017700000001/', 'http://127.1/', 'http://127.0.1/', 'http://0x7f.0.0.1:8080/',
    'http://00000177.0.0.1/',
  ],
  'number forms of private and metadata addresses': [
    'http://2852039166/', 'http://0xa9fea9fe/', 'http://0251.0376.0251.0376/', 'http://167772161/', 'http://0x0a000001/',
    'http://3232235777/', 'http://0xc0a80101/', 'http://10.1/', 'http://192.168.257/',
  ],
  'D40: carrier-grade NAT, multicast, broadcast and reserved ranges': [
    'http://100.64.0.1/', 'http://100.127.255.254/', 'http://224.0.0.1/', 'http://239.255.255.250:1900/', 'http://255.255.255.255/',
    'http://240.0.0.1/', 'http://0.0.0.1/',
  ],
  'look-alike host spellings': [
    'http://127.0.0.1./hook', 'http://127。0。0。1/', 'http://１２７.０.０.１/', 'http://①②⑦.⓪.⓪.①/', 'http://127%2e0%2e0%2e1/',
    'HTTP://127.0.0.1/', 'http://127.0.0.1\\@hook.invalid/', 'http://hook.invalid@127.0.0.1/', 'http://127.0.0.1#@hook.invalid/',
    'http://127.0.0.1?@hook.invalid/', 'http://hook.invalid:80@10.0.0.1/', 'http://10.0.0.1:80\\@hook.invalid/',
  ],
};

describe('webhook address rules: IPv4', () => {
  let ctx;

  before(async () => {
    ctx = await setupOrg();
  });

  for (const [group, urls] of Object.entries(groups)) {
    test(`${group}: 400 validation_error`, async () => {
      for (const url of urls) {
        const res = await registerWebhook(ctx.owner.token, ctx.org.id, url, ['order.paid']);
        try {
          expectError(res, 400, 'validation_error');
        } catch (err) {
          err.message = `${url}: ${err.message}`;
          throw err;
        }
      }
    });
  }

  after(async () => {
    const res = await listWebhooks(ctx.owner.token, ctx.org.id);
    assert.equal(res.body?.items?.length, 0, 'a refused URL was stored');
  });

  test('a public address next to a private range is accepted', async () => {
    const own = await setupOrg();
    for (const url of ['http://8.8.8.8/hook', 'https://172.32.0.1/hook', 'http://11.0.0.1/hook', 'http://192.167.255.255/hook']) {
      const res = await registerWebhook(own.owner.token, own.org.id, url, ['ticket.checked_in']);
      assert.equal(res.status, 201, `${url}: ${brief(res)}`);
    }
  });
});
