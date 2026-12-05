// Regression: a description written inside a one-line `{ ... }` mapping in
// docs/openapi.yaml must not hold a bare comma. YAML ends the value at the
// comma and reads the rest as another key, so the schema gains an unknown
// keyword and strict validators refuse it (review of the fees and tax landing).
//
// The check: split the inside of each one-line mapping at the commas that
// are outside quotes, brackets and braces. Every piece must then be a
// `key: value` pair with a plain word as its key. A piece such as
// `before any discount.` is the tail of a value that was cut at its comma.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** The pieces between top-level commas of the text inside `{ }`. */
function pieces(inside) {
  const out = [];
  let piece = '';
  let quote = null;
  let depth = 0;
  for (const ch of inside) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      // An apostrophe inside a word (ticket type's) does not open a quote.
      if (/[\s:,\[{]$/.test(piece) || piece === '') quote = ch;
    } else if (ch === '[' || ch === '{') {
      depth += 1;
    } else if (ch === ']' || ch === '}') {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      out.push(piece);
      piece = '';
      continue;
    }
    piece += ch;
  }
  out.push(piece);
  return out;
}

/** The pieces of a one-line mapping that are not `key: value`, or [] when the line has none. */
function strayPieces(line) {
  const m = /^\s*(?:- )?[\w$'"-]+:\s*\{(.*)\}\s*$/.exec(line);
  if (!m || !/\bdescription:/.test(m[1])) return [];
  return pieces(m[1])
    .map((piece) => piece.trim())
    .filter((piece) => piece !== '' && !/^[A-Za-z_$][\w$-]*:(\s|$)/.test(piece));
}

test('openapi check: the comma that split a description is found', () => {
  const broken = "        price_cents: { type: integer, minimum: 0, description: The ticket type's price at order time, before any discount. }";
  assert.deepEqual(strayPieces(broken), ['before any discount.']);
});

test('openapi check: valid one-line mappings pass', () => {
  for (const line of [
    "        fee_cents: { type: integer, minimum: 0, description: Service fee per ticket (Addendum B). }",
    "        note: { type: string, description: 'A quoted text, with a comma' }",
    '        note: { type: string, description: "A quoted text, with a comma" }',
    '        amount: { description: A plain text, minimum: 0 }',
    "        team_id: { anyOf: [{ $ref: '#/components/schemas/Id' }, { type: 'null' }] }",
    "        price: { type: integer, description: The ticket type's price }",
    '        plain: { type: integer, minimum: 0 }',
  ]) {
    assert.deepEqual(strayPieces(line), [], line);
  }
});

test('openapi: no one-line mapping in docs/openapi.yaml has a description cut at a comma', () => {
  const lines = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8').split('\n');
  const bad = [];
  lines.forEach((line, i) => {
    const stray = strayPieces(line);
    if (stray.length > 0) bad.push(`${i + 1}: ${stray.join(' | ')}`);
  });
  assert.deepEqual(bad, []);
});
