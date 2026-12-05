// How a PostgreSQL bigint becomes a JavaScript value. Sequence numbers,
// counts and money sums are read as numbers, which hold whole numbers
// exactly only up to 2^53 - 1. A value past that would lose digits, so it
// is refused instead of rounded: the query fails and the request is a 500,
// never a response with an amount that is slightly wrong. The caps in
// src/shared/limits.ts keep real values far below the line.
//
// This file has no imports so that a test can load it directly.

export function parseInt8(text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) {
    throw new RangeError('A bigint value from the database is outside the range a number holds exactly');
  }
  return value;
}
