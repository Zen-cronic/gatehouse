// D40: webhook URLs that point inwards through IPv6, IPv4-mapped IPv6 or a host name.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
import { expectError } from '../helpers/api.mjs';
import { brief, listWebhooks, registerWebhook, setupOrg } from '../helpers/webhooks.mjs';

const groups = {
  'IPv6 loopback': [
    'http://[::1]/hook', 'http://[::1]:8080/api/health', 'https://[::1]/', 'http://[0:0:0:0:0:0:0:1]/', 'http://[0000:0000:0000:0000:0000:0000:0000:0001]/',
    'http://[::0001]:5432/',
  ],
  'IPv6 unique-local': ['http://[fc00::1]/', 'http://[fd00::1]/', 'http://[fd12:3456:789a:1::1]:8080/', 'http://[fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/'],
  'IPv6 link-local and the unspecified address': ['http://[fe80::1]/', 'http://[fe80::a00:27ff:fe4e:66a1]/', 'http://[febf::1]/', 'http://[::]/', 'http://[::]:8080/api/health'],
  'IPv4-mapped IPv6': [
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:127.0.0.1]:8080/api/health', 'http://[::ffff:7f00:1]/', 'http://[0:0:0:0:0:ffff:7f00:0001]/',
    'http://[::ffff:10.0.0.1]/', 'http://[::ffff:a00:1]/', 'http://[::ffff:192.168.1.1]/', 'http://[::ffff:172.16.0.1]/',
    'http://[::ffff:169.254.169.254]/latest/meta-data/', 'http://[::ffff:a9fe:a9fe]/', 'http://[::ffff:0.0.0.0]/', 'http://[::FFFF:127.0.0.1]/',
  ],
  'D40: IPv6 multicast and the IPv6 metadata address': ['http://[ff02::1]/', 'http://[ff05::1:3]/', 'http://[fd00:ec2::254]/latest/meta-data/'],
  'localhost by name': [
    'http://localhost/hook', 'http://localhost:8080/api/health', 'https://localhost/', 'http://LOCALHOST/', 'http://LocalHost:5432/',
  ],
  // Docker writes these names into the container's hosts file, where they point at ::1.
  'other names for loopback inside the container': ['http://localhost./', 'http://ip6-localhost/', 'http://ip6-loopback:8080/api/health'],
};

describe('webhook address rules: IPv6 and host names', () => {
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

  // Public names whose DNS records point at a loopback or private address.
  // Each is tried only when this machine sees that answer too.
  const rebinding = [
    ['localtest.me', '127.0.0.1'],
    ['127.0.0.1.nip.io', '127.0.0.1'],
    ['10.0.0.1.nip.io', '10.0.0.1'],
    ['169.254.169.254.nip.io', '169.254.169.254'],
  ];
  for (const [host, inner] of rebinding) {
    test(`a public name that resolves to ${inner} (${host}): 400 validation_error`, async (t) => {
      const seen = await lookup(host, { family: 4 }).then((r) => r.address, () => null);
      if (seen !== inner) return t.skip(`${host} does not resolve to ${inner} from here`);
      for (const url of [`http://${host}/hook`, `http://${host.toUpperCase()}:8080/api/health`]) {
        expectError(await registerWebhook(ctx.owner.token, ctx.org.id, url, ['order.paid']), 400, 'validation_error');
      }
    });
  }

  after(async () => {
    const res = await listWebhooks(ctx.owner.token, ctx.org.id);
    assert.equal(res.body?.items?.length, 0, 'a refused URL was stored');
  });

  test('a public IPv6 address is accepted', async () => {
    const own = await setupOrg();
    const res = await registerWebhook(own.owner.token, own.org.id, 'https://[2606:4700:4700::1111]/hook', ['order.paid']);
    assert.equal(res.status, 201, brief(res));
  });
});
