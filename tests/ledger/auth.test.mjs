// Ledger: who may read it, tenancy and the D1 order of checks.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { getLedger, paidOrderSetup, cast, assertSummary } from '../helpers/refunds.mjs';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';
let s;
let people;

before(async () => {
  s = await paidOrderSetup({ quantity: 1, price_cents: 2000 });
  people = await cast(s.owner.token, s.org.id);
});

test('R-LA1: the owner reads the ledger (200)', async () => {
  const res = await getLedger(s.owner.token, s.org.id);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.summary.gross_cents, 2000);
});

test('R-LA2: no token returns 401 unauthenticated', async () => {
  expectError(await getLedger(undefined, s.org.id), 401, 'unauthenticated');
});

test('R-LA3: an invalid token returns 401 unauthenticated', async () => {
  expectError(await getLedger('not-a-real-token', s.org.id), 401, 'unauthenticated');
});

test('R-LA4: staff get 403 forbidden', async () => {
  expectError(await getLedger(people.staff.token, s.org.id), 403, 'forbidden');
});

test('R-LA5: a user who is not a member gets 404', async () => {
  expectError(await getLedger(people.outsider.token, s.org.id), 404, 'not_found');
});

test('R-LA6: the buyer of an order in the org gets 404', async () => {
  expectError(await getLedger(s.buyer.token, s.org.id), 404, 'not_found');
});

test('R-LA7: the owner of another org gets 404', async () => {
  expectError(await getLedger(people.otherOwner.token, s.org.id), 404, 'not_found');
});

test('R-LA8: an unknown org returns 404', async () => {
  expectError(await getLedger(s.owner.token, UNKNOWN), 404, 'not_found');
});

test('R-LA9 D1: no token wins over an unknown org (401)', async () => {
  expectError(await getLedger(undefined, UNKNOWN), 401, 'unauthenticated');
});

test('R-LA10 D1: staff role wins over a bad limit (403)', async () => {
  expectError(await getLedger(people.staff.token, s.org.id, 'limit=0'), 403, 'forbidden');
});

test('R-LA11 D1: not a member wins over a bad cursor (404)', async () => {
  expectError(await getLedger(people.outsider.token, s.org.id, 'cursor=nonsense'), 404, 'not_found');
});

test('R-LA12 D1: the owner with a bad limit gets 400 validation_error', async () => {
  expectError(await getLedger(s.owner.token, s.org.id, 'limit=0'), 400, 'validation_error');
});

test('R-LA13: another org\'s owner reading their own ledger sees none of this org\'s money', async () => {
  const res = await getLedger(people.otherOwner.token, people.otherOrg.id);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.items, []);
  assertSummary(res.body.summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
});
