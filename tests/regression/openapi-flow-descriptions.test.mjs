// Regression: a description written inside a one-line `{ ... }` mapping in
// docs/openapi.yaml must not hold a bare comma. YAML ends the value at the
// comma and reads the rest as another key, so the schema gains an unknown
// keyword and strict validators refuse it (review of the fees and tax landing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lines = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8').split('\n');

test('openapi: an unquoted description inside a one-line mapping has no comma', () => {
  const bad = [];
  lines.forEach((line, i) => {
    // The text after `description:` up to the closing brace, when it is not quoted.
    const m = /\{[^{}]*\bdescription:\s*([^'"`{}][^{}]*)\}\s*$/.exec(line);
    if (m && m[1].includes(',')) bad.push(`${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual(bad, []);
});
