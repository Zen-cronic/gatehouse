// Regression: an error that escapes every handler does not end the process,
// unless such errors keep coming. Unit-style: no request can be made to
// throw outside its handler on purpose, so this pins the rule itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FaultBudget } from '../../src/shared/process-faults.ts';

test('faults: an escaped error now and then never asks for an exit', () => {
  const budget = new FaultBudget(20, 60_000);
  for (let i = 0; i < 500; i += 1) assert.equal(budget.record(i * 5_000), false);
});

test('faults: more than 20 within a minute asks for an exit', () => {
  const budget = new FaultBudget(20, 60_000);
  for (let i = 0; i < 20; i += 1) assert.equal(budget.record(1_000 + i), false);
  assert.equal(budget.record(1_100), true);
});

test('faults: old errors fall out of the window', () => {
  const budget = new FaultBudget(2, 1_000);
  assert.equal(budget.record(0), false);
  assert.equal(budget.record(10), false);
  assert.equal(budget.record(1_500), false);
  assert.equal(budget.record(1_600), false);
  assert.equal(budget.record(1_700), true);
});
