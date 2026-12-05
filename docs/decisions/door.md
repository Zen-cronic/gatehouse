# Decisions: door

Judgment calls made while building check-in, the attendee list, CSV import and export, and cover images (`src/modules/door/`). `SPEC.md` and section A of `DECISIONS.md` (D23, D30, D35 to D38) win wherever they speak; these fill what they leave open.

## Check-in

| Id | Open point | Our call | Why |
|---|---|---|---|
| G1 | Codes that cannot be a ticket code | `code` must be a string of 1 to 1,000 characters (otherwise 400 `validation_error`). A string that is not 1 to 128 base64url characters names no ticket: 404 `not_found`, without a database lookup. | Codes are base64url (192 random bits); odd input never reaches SQL |
| G2 | One ticket, many scanners | The transaction first share-locks the caller's membership row (no row: 404; a role that may not check in: 403), so a removal is ordered against the check-in. Then one conditional `UPDATE ... WHERE status = 'valid'`. The row lock makes every other request re-read the row and update nothing; the reason (`already_checked_in`, `ticket_void`, 404) is then read from the row as it is. `ticket.checked_in` is queued in the same transaction. | Exactly one 200 under any concurrency, with no read-then-write window |
| G3 | Timing of code lookups | The code is found through the unique index on `tickets.code`, scoped to the event and the org in the same statement. There is no separate string comparison to make constant-time. | 192-bit codes cannot be found by timing an index probe; a code of another event or org is a 404 like an unknown one |
| G4 | Drafts | Tickets of a draft event (only possible through an import) can be checked in. | The spec limits check-in by ticket state, not event state |
| G5 | `checked_in_at` | Stored in whole seconds, so the value in the response, the attendee list and the export is the same. | D3 |

## Attendees

| Id | Open point | Our call | Why |
|---|---|---|---|
| G6 | `q` | At most 254 characters, otherwise 400. Lower-cased before it is used and before it binds the cursor, so `?q=Ana` and `?q=ana` share cursors. An empty `q` is no filter and binds the cursor exactly like no `q`. `%`, `_` and `\` are escaped for `ILIKE`. | D7 says to bind filters in one form; 254 is the longest email |

## CSV import

| Id | Open point | Our call | Why |
|---|---|---|---|
| G7a | Uploads and membership | The import and cover-upload write transactions share-lock the caller's membership first, as check-in does: a member removed before the write gets 404 (403 if the role no longer allows it) and nothing changes. The regression tests for this (`door-upload-removed-member.test.mjs`, which hold back the body) pass without the in-transaction lock too, because the pipeline already re-checks membership once the body has arrived; the lock closes the remaining gap between that re-check and the write, which HTTP cannot drive. | The body can arrive long after the role check |
| G7 | Order of checks | The upload (400; 413 for more than 1,048,576 bytes), then UTF-8 and CSV syntax (400), the header (400), the number of data rows (413 above 1,000), each row (reported in `errors`), then in one transaction the event's state (409 `event_cancelled`) and the stock (409 `sold_out`). | D1: body problems before state conflicts |
| G8 | Header spelling | Header names are trimmed and compared ignoring case. Data cells are not trimmed: an email with spaces around it is an invalid row (D4). | A spreadsheet may save `Email`; data keeps D4's rule |
| G9 | Text that is not CSV | Invalid UTF-8 or a NUL character is 400 `validation_error` for the whole file. A quoted cell that never closes runs to the end of the file and makes that last row an error; the rows before it are imported, because the spec says "Invalid rows are skipped and reported as `errors: [{row, reason}]` ... Valid rows are still imported." (An unclosed quote in the header is still a 400: without a header there are no rows.) A quote inside an unquoted cell is kept as a character. Text between a closing quote and the next comma or line end (`"Lee"extra`) makes that row an error, never a changed value. The reader skips blank lines as it reads and stops once it holds the header and 1,001 data rows. | A file that cannot be read has no rows to report; a bounded reader keeps a 1 MB file of blank lines cheap |
| G10 | Names | A name made only of spaces counts as empty. A name may hold commas, quotes and line breaks when quoted. | D36 says an empty name is invalid |
| G11 | Stock | Inside the transaction, the event's ticket types are locked in ascending id order and names are resolved then, so a rename or a quantity change cannot fall between the lookup and the reservation. Lapsed holds on the event's ticket types are released first with the orders module's `releaseLapsedHolds` (waitlist first), so a unit is free the moment its hold lapses (D29). Each ticket type's valid rows are reserved with `reserveStock(..., 'sold')`, in ascending id order. If any type has too few left, the whole file is 409 `sold_out` and nothing is written (the spec's rule; nothing is partly imported). | The stock CHECK makes an oversell impossible even under concurrent imports and orders |
| G12 | Sales window and webhooks | An import ignores the sales window (comps are not sales) and fires no webhook (no event type covers it). | The spec lists no webhook for imports |

## CSV export

| Id | Open point | Our call | Why |
|---|---|---|---|
| G13 | Rows and memory | Read in full first: 1,000 rows at a time in one repeatable-read transaction, each page kept as a Buffer. The transaction ends and the connection is returned before anything is sent; the Buffers are then streamed. A client that reads slowly or stops costs only its own response in memory, never a database connection or an open transaction. Ticket codes are never selected. The transaction's first statement reads the caller's membership (404 if gone, 403 if the role no longer allows it), so the right to export and the rows exported come from the same snapshot. Between pages the export checks whether the client has closed the connection and stops reading if so. | Holding a connection while a client stalls let the database's idle-transaction timeout kill the connection and the process, and slow downloads could drain the pool; a 10,000-ticket event is about 1 MB, and no single string has to hold a larger one |
| G14 | Headers | `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="attendees.csv"`. The formula guard applies to every cell, emails included. | Opened as a download, never rendered |

## Covers

| Id | Open point | Our call | Why |
|---|---|---|---|
| G15 | Detection | From the first bytes only (D38): a file that starts with the 8-byte PNG signature is a PNG, one that starts with `FF D8 FF` is a JPEG, whatever follows. Anything else, an empty file or one shorter than a signature included, is 400 `unsupported_media_type` and the old cover stays; the file name and declared type are ignored. The rest of the file is not parsed. (Updated: an earlier version also required a complete chunk or segment structure; that refused a signature followed by padding, which the spec and D38 accept, and was removed.) | The spec says "detected from the file contents" and D38 "the type is read from the first bytes only"; what follows the signature is harmless because the bytes are only ever served as an image under G18 |
| G16 | Size | The upload route accepts a file of up to 5,242,880 bytes (413 `payload_too_large` above, checked before the type, whatever the first bytes are). The request limit is that plus 64 KB for the multipart framing, so a file of exactly the limit is accepted. | D38 |
| G17 | Order of checks | The type (400) before the event's state (409 `event_cancelled`). Drafts accept a cover. | D1, D23 |
| G18 | Serving | `Content-Type` from the type detected at upload (never the declared one), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Content-Disposition: inline`. | The bytes are only ever an image |

## Export limits

| Id | Open point | Our call | Why |
|---|---|---|---|
| G19 | Memory held by exports | At most 8 exports are in progress per process and at most 2 per org. One more is refused at once with 429 `rate_limited` and `Retry-After: 2` (overload protection like F31, not a per-caller rate limit; nothing is queued). The CSV is handed to the response in 64 KB slices and each page is let go once sent. A download whose client reads nothing for 60 seconds is dropped, which closes the response and frees its memory and its slot. | Each export holds its CSV until it is sent (G13), so the total must be capped whatever clients do; the per-org cap keeps one org from taking every slot |
| G20 | Worst-case memory | 8 times the largest export. Measured: 10,000 tickets with ordinary names export as about 1.15 MB (about 9 MB for 8); 60,000 rows with 190-character names as about 17 MB (about 140 MB for 8). At 1,000,000 tickets with ordinary fields an export is about 100 MB (about 800 MB for 8). The spec puts no limit on tickets per event, so there is no hard bound: the largest possible row (every field at its length limit in 4-byte characters, quoted) is about 3.5 KB, or 3.5 GB per million such rows. After an export ends, a finished connection may still hold up to about 64 KB. | Stated so an operator can size the container |
| G21 | Effect on normal traffic | Checked on the door stack with an event of 10,000 tickets: 50 clients reading the attendee list for 20 seconds had p95 30 ms (about 47,700 requests) without exports, and p95 30 ms (about 48,300 requests, no errors) with one more client exporting the event back to back (257 exports, all 200, 1.15 MB each, slowest 136 ms). | The cap must not touch an ordinary export under the load profile |

## Teams (Addendum A)

Updated 2026-12-05: the door routes under the team rules. Section C of `DECISIONS.md` (A1 to A20) wins wherever it speaks; the team rules themselves live only in `src/shared/access.ts`.

| Id | Open point | Our call | Why |
|---|---|---|---|
| G22 | A door route for an event the caller cannot see | 404 `not_found` at stage 2 (`loadOrgEvent` asks `canSee(ctx.access, event.team_id)`), the same answer as an unknown event or another org's, and before any 400: a bad code, a bad file, a bad `limit` or a GIF cover all answer 404 there. | Rule 8 (hidden events are 404, not 403) and D1 (404 before 400) |
| G23 | A team change or a removal during a write | Check-in, import and cover upload call `lockDoorAccess` first in their transaction: `lockAccess` (404 if the membership is gone), then 403 if the role does not allow the route. Once the event row is read under its lock (`FOR SHARE` for check-in and import, after their turn in the event's queue, see G27; `FOR UPDATE` for the cover), `assertCanSee` checks its `team_id` against that access: 404 if the caller can no longer see it. A team change that came first is seen; one that comes later waits for the write. | The stage-2 check runs outside the transaction, so it alone cannot order the write against a team change |
| G24 | A code of an event the caller cannot see | Answers exactly like an unknown code: the same 404 and message, at any door, including the door of an event with no team. Nothing is checked in. The code lookup is scoped to the door's event, which the caller can see (G3). | A different answer would tell staff that a code exists at an event hidden from them |
| G25 | Access in the export | The export's repeatable-read transaction takes the caller's access through `lockDoorAccess` and reads the event's `team_id` first, so the right to export and the rows exported come from the same snapshot (as G13 does for the membership). | A caller moved out of sight of the event before the snapshot gets 404 and no CSV |
| G26 | The public cover route | Unchanged: `GET /api/events/:eventId/cover` serves the cover of a published event to anyone, whatever its team. | Rule 9: public routes are not affected by teams |
| G27 | The event's queue before the event row (2026-12-05) | Check-in and the CSV import call `queueOnEvent(tx, eventId, 'shared')` after `lockDoorAccess` and before their shared lock on the event row, like every other transaction under an event. A change to the event (edit, publish, cancel) then waits only for the door requests already in, and later ones wait behind it. The cover upload is in G28. | PostgreSQL lets a new shared row lock join the ones held while an exclusive request waits. With 40 clients checking in, an owner's PATCH of the event had a median of 292 ms (up to 781 ms) and held the event's queue while it waited, so orders and payments waited behind it; with the queue the median is 59 ms (up to 155 ms). Check-in at 50 clients is unchanged within noise: 1,191 and 1,276 requests a second with p95 69 and 63 ms before, 1,146 and 1,323 with p95 72 and 63 ms after |
| G28 | The cover upload takes the event's queue alone (2026-12-05) | The upload changes the event row, so it calls `queueOnEvent(tx, eventId, 'exclusive')` after `lockDoorAccess` and before its `FOR UPDATE` on the event row, like an edit, a publish or a cancellation. | Measured: with 40 buyers ordering on the event, the upload's row lock never found a gap between their shared locks; it waited 20 s for its statement to time out and answered 500, while 9,400 orders were answered. With the queue every upload answers 200 and is passed by about 45 orders, the ones already in flight |
