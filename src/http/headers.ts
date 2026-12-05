// Response header values. Node refuses to send a header value that holds a
// line break, another control character or a character outside Latin-1, and
// a line break in a header is also how a response gets split in two. Every
// header a handler or an error sets passes through here, so a value built
// from data can do neither: anything but printable ASCII is percent-encoded.
//
// This file has no imports so that a test can load it directly.

/** Any value as text that is always safe to send as a header value. */
export function safeHeaderValue(value: unknown): string {
  return String(value)
    .toWellFormed()
    .replace(/[^\x20-\x7e]/gu, (character) => encodeURIComponent(character));
}

/** `safeHeaderValue` for every value of a header map. */
export function safeHeaders(headers: Record<string, unknown>): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) safe[name] = safeHeaderValue(value);
  return safe;
}
