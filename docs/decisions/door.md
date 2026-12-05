# Decisions: door

Judgment calls made while building check-in, the attendee list, CSV import and export, and cover images (`src/modules/door/`). `SPEC.md` and section A of `DECISIONS.md` (D23, D30, D35 to D38) win wherever they speak; these fill what they leave open.

## Check-in

| Id | Open point | Our call | Why |
|---|---|---|---|
| G1 | Codes that cannot be a ticket code | `code` must be a string of 1 to 1,000 characters (otherwise 400 `validation_error`). A string that is not 1 to 128 base64url characters names no ticket: 404 `not_found`, without a database lookup. | Codes are base64url (192 random bits); odd input never reaches SQL |
| G2 | One ticket, many scanners | One conditional `UPDATE ... WHERE status = 'valid'`. The row lock makes every other request re-read the row and update nothing; the reason (`already_checked_in`, `ticket_void`, 404) is then read from the row as it is. `ticket.checked_in` is queued in the same transaction. | Exactly one 200 under any concurrency, with no read-then-write window |
| G3 | Timing of code lookups | The code is found through the unique index on `tickets.code`, scoped to the event and the org in the same statement. There is no separate string comparison to make constant-time. | 192-bit codes cannot be found by timing an index probe; a code of another event or org is a 404 like an unknown one |
| G4 | Drafts | Tickets of a draft event (only possible through an import) can be checked in. | The spec limits check-in by ticket state, not event state |
| G5 | `checked_in_at` | Stored in whole seconds, so the value in the response, the attendee list and the export is the same. | D3 |

## Attendees

| Id | Open point | Our call | Why |
|---|---|---|---|
| G6 | `q` | At most 254 characters, otherwise 400. Lower-cased before it is used and before it binds the cursor, so `?q=Ana` and `?q=ana` share cursors. An empty `q` is no filter. `%`, `_` and `\` are escaped for `ILIKE`. | D7 says to bind filters in one form; 254 is the longest email |

## CSV import

| Id | Open point | Our call | Why |
|---|---|---|---|
| G7 | Order of checks | The upload (400; 413 for more than 1,048,576 bytes), then UTF-8 and CSV syntax (400), the header (400), the number of data rows (413 above 1,000), each row (reported in `errors`), then in one transaction the event's state (409 `event_cancelled`) and the stock (409 `sold_out`). | D1: body problems before state conflicts |
| G8 | Header spelling | Header names are trimmed and compared ignoring case. Data cells are not trimmed: an email with spaces around it is an invalid row (D4). | A spreadsheet may save `Email`; data keeps D4's rule |
| G9 | Text that is not CSV | Invalid UTF-8, a NUL character, or a quoted cell that never closes is 400 `validation_error` for the whole file. A quote inside an unquoted cell is kept as a character. | A file that cannot be read has no rows to report |
| G10 | Names | A name made only of spaces counts as empty. A name may hold commas, quotes and line breaks when quoted. | D36 says an empty name is invalid |
| G11 | Stock | Each ticket type's valid rows are reserved with `reserveStock(..., 'sold')`, in ascending id order. If any type has too few left, the whole file is 409 `sold_out` and nothing is written (the spec's rule; nothing is partly imported). | The stock CHECK makes an oversell impossible even under concurrent imports and orders |
| G12 | Sales window and webhooks | An import ignores the sales window (comps are not sales) and fires no webhook (no event type covers it). | The spec lists no webhook for imports |

## CSV export

| Id | Open point | Our call | Why |
|---|---|---|---|
| G13 | Rows and memory | Read 1,000 rows at a time from one repeatable-read snapshot and written as text page by page. Ticket codes are never selected. | A consistent file without holding every row as an object |
| G14 | Headers | `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="attendees.csv"`. The formula guard applies to every cell, emails included. | Opened as a download, never rendered |

## Covers

| Id | Open point | Our call | Why |
|---|---|---|---|
| G15 | Detection | PNG is the 8-byte PNG signature; JPEG is `FF D8 FF`. Anything else, an empty file included, is 400 `unsupported_media_type`. The rest of the file is not parsed. | The spec asks for detection from the contents only |
| G16 | Size | The upload route accepts a file of up to 5,242,880 bytes (413 above). The request limit is that plus 64 KB for the multipart framing, so a file of exactly the limit is accepted. | D38 |
| G17 | Order of checks | The type (400) before the event's state (409 `event_cancelled`). Drafts accept a cover. | D1, D23 |
| G18 | Serving | `Content-Type` from the stored type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Content-Disposition: inline`. | The bytes are only ever an image |
