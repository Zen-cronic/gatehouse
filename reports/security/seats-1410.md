# Security pass: reserved seats (Addendum B, part 3)

Date: 2026-12-05. Black-box against `http://localhost:8191` only. The implementation (`src/`, `migrations/`, `docs/`, `tests/seats/`, `tests/regression/`) was not read. The stack was shared with a test run and a load run.

## Summary

7 scripts, 220 checks, 220 passed, 0 failed. No finding.

| Scenario | Script | Result |
|---|---|---|
| 1. Odd labels and length limits (create and order line) | `security/seats-1-labels.mjs` | 92 pass, 0 fail |
| 2. Cost of bad input (5,001 seats, ~1 MB lists, ~1 MB label) | `security/seats-2-cost.mjs` | 9 pass, 0 fail |
| 3. Labels of another ticket type, event or org | `security/seats-3-cross-type.mjs` | 14 pass, 0 fail |
| 4. Seat map: draft, cancelled, foreign ids, cursors | `security/seats-4-seat-map.mjs` | 40 pass, 0 fail |
| 5. Mass assignment on every seat write route | `security/seats-5-mass-assignment.mjs` | 18 pass, 0 fail |
| 6. No holder data on public routes | `security/seats-6-holder-privacy.mjs` | 33 pass, 0 fail |
| 7. Extra: two lines, races, idempotency, pay-cancel race | `security/seats-7-races.mjs` | 14 pass, 0 fail |

Shared setup: `security/seats-common.mjs`. Run each with `BASE_URL=http://localhost:8191 node security/seats-<n>-<name>.mjs`.

## What was observed

1. Labels: only ASCII letters, digits and hyphens of 1 to 10 characters are accepted. Empty, 11 characters, accented and look-alike letters (Cyrillic, Greek, Kelvin sign, dotless i, sharp s), full-width and Arabic-Indic digits, combining marks, NUL, control characters, zero-width and RTL characters, leading or trailing spaces, SQL and template fragments, a 10,000-character label, numbers, null, booleans, arrays and objects all get 400 `validation_error` on create and in order lines. Labels that differ only in case and exact duplicates are refused at create. Look-alikes never fold onto a real seat (no Unicode case folding). Lower-case order labels match, and responses use the created label. A label of only `-` is accepted; it fits the stated rule.
2. Cost (median of 7, worst): 5,001 seats 19.6/25.6 ms (create), 9.6/16.4 ms (order); ~1 MB list of many labels 64.0/116.6 ms (create), 59.0/85.3 ms (order); one ~1 MB label 27.5/50.1 ms (create, 400) and 10.9/23.8 ms (order, 413). Bodies a little over 1 MB get 413 `payload_too_large`. The ~1 MB many-label create is the slowest case: its median stayed under 100 ms on both runs (77.6 ms and 64.0 ms), with single sends up to 117 ms under the shared load. Exactly 5,000 seats is accepted.
3. A label of another type, another event, another org or a draft event gives the same 400 as a label that exists nowhere, with no foreign id in the body, and no seat map changes. The same label in two types of one event is held only in the type named. `seat_unavailable` carries no holder data, and a partly unavailable order holds nothing.
4. Seat maps of draft and cancelled events are 404 for everyone, including the org owner, byte-for-byte the same as unknown ids. A ticket type of another event in the path is 404. Malformed ids are 4xx. Cursors from another seat map, from the event list, from the cancelled event, or altered, truncated, padded, forged, numeric or SQL-like are 400. A cursor issued while an event was published gives 404 after it is cancelled. An unseated type's seat map is `200` with an empty list (the spec does not say what it should return).
5. Create, pay, refund and PATCH refuse unknown fields with 400 (`... is not a known field`). Cancel refuses any body. PATCH with `seats` or `quantity` on a seated type is 400. The seat map and counts never changed. A waitlist join with `seats` is accepted, but the promotion took the freed seat, not the one asked for.
6. Seat map items have only `label` and `status`. No order id, user id, email, name, ticket id or code appears in the seat map, the event detail, the public event list or the response headers, for held and sold seats, whoever asks.
7. The same seat in two lines (case differs) is 400. `max_per_order` counts seats across lines. 20 users racing for one seat: one 201 and 19 `seat_unavailable`, no 5xx. 20 overlapping orders by one user under 20 keys: no seat held twice. One key sent 20 times at once, with seats reordered and in different case: one order and no conflicts. The same key with another seat is 409 `idempotency_conflict`. Pay and cancel at once: the order state and seat state agree.

## Not run

- Dependency, image and secret scans (out of scope for this pass).
- Seat behaviour on hold expiry (needs a short `ORDER_HOLD_SECONDS`; this shared stack uses the default).
- Transfers keeping a seat, CSV import refusing seated rows, check-in, attendee and export `seat` column.
- Team-scoped staff access to seated ticket type routes (Addendum A rules).
- Event cancellation releasing seats of pending orders, beyond the cancelled-map 404.
