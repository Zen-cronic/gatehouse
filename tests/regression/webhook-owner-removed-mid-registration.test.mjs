// Review finding: an owner removed while their webhook registration waits on
// DNS must not end up with a webhook. The owner check and the insert are one
// atomic step after the wait: if the removal wins, the registration is a 404
// and no webhook exists.
//
// The host is a random label under a public wildcard-DNS zone, so the lookup
// goes to the network and takes a moment. If this machine answers it faster
// than the removal can land, a round proves nothing and passes.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

const ROUNDS = 12;
// A 201 that reaches the client this long after the removal's 204 was
// written after the removal committed.
const MARGIN_MS = 40;

describe('webhook registration racing the owner\'s removal', () => {
  test('a registration that finishes after its owner was removed is a 404 and leaves no webhook', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const leaving = await registerUser({ name: 'Ottilie Brandvold' });
      const staying = await registerUser({ name: 'Casimir Oyelaran' });
      const org = await createOrg(leaving.token, { name: 'Northgate Assembly Rooms' });
      const added = await addMember(leaving.token, org.id, staying.email, 'owner');
      assert.equal(added.status, 201, added.text);

      const url = `http://${uniq('slow')}${round}.nip.io/hook`;
      let regAt = 0;
      const registering = api('POST', `/api/orgs/${org.id}/webhooks`, {
        token: leaving.token,
        body: { url, events: ['order.paid'] },
      }).then((res) => {
        regAt = Date.now();
        return res;
      });
      await new Promise((resolve) => setTimeout(resolve, 10 + (round % 4) * 10));
      const removed = await api('DELETE', `/api/orgs/${org.id}/members/${leaving.user.id}`, { token: staying.token });
      const removedAt = Date.now();
      assert.equal(removed.status, 204, removed.text);
      const reg = await registering;

      const list = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: staying.token });
      assert.equal(list.status, 200, list.text);
      if (reg.status === 201) {
        assert.ok(
          regAt - removedAt < MARGIN_MS,
          `round ${round}: the registration answered 201 ${regAt - removedAt} ms after the owner was removed`,
        );
        assert.equal(list.body.items.length, 1);
      } else {
        assert.equal(reg.status, 404, `round ${round}: ${reg.status} ${reg.text}`);
        assert.deepEqual(list.body.items, [], `round ${round}: a webhook exists after a 404`);
      }
    }
  });
});
