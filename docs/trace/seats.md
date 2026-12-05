# Trace: reserved seats (Addendum B, part 3)

Spec: `SPEC.md`, "Addendum B", section "3. Reserved seats", plus the original spec's rules it leans on (pagination, public routes, orders, idempotency, waitlist, CSV) and `DECISIONS.md` (D1, D7, D8, D24, D25, D26, D34, D36, D37, B4, B7, B8). Tests are black-box over HTTP and use the shared helpers plus `tests/helpers/seats.mjs`.

Origin: SPEC (a sentence of the addendum or the spec), DECISION (pinned by a `DECISIONS.md` id), DERIVED (a usual hidden check that follows from the spec), ASSUMED (the spec and the decisions are silent; see the list at the end).

Status on 2026-12-05: written before the feature exists. Every file loads; every test fails at setup with 400 `validation_error` ("seats is not a known field"), except the `S-TT4` and `S-E1` 400 cases, which pass for that same reason today, and `hold.expiry.test.mjs`, which skips unless `ORDER_HOLD_SECONDS` is 1 to 5.

## Seated ticket types (`tests/seats/ticket-types.test.mjs`)

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| S-TT1 | "Create it with `seats` ... instead of `quantity`. Its `quantity` is the number of seats." | SPEC, B8 | S-TT1 |
| S-TT2 | "Labels are 1 to 10 characters: letters, digits and hyphens, such as `A12` or `BAL-3`." (accepted edges) | SPEC | S-TT2 |
| S-TT3 | "A list of 1 to 5,000 seat labels" (5,000 accepted) | SPEC | S-TT3 |
| S-TT4 | 0 labels, 5,001 labels, a label of 0 or 11 characters, a space, underscore or dot, a non-string label, a non-list `seats`: 400 `validation_error`, nothing created | SPEC, DERIVED (non-list, non-string, no side effect) | S-TT4 (11 cases) |
| S-TT4 | "They are unique within the ticket type" (duplicate, and the same label in another case) | SPEC, DERIVED (case: orders match ignoring case, so two labels that differ only in case could not be told apart) | S-TT4 |
| S-TT4 | "Sending both `seats` and `quantity`, or neither, returns 400." | SPEC | S-TT4 |
| S-TT5 | An unseated type behaves as before; `seated: false`; PATCH `quantity` still works | SPEC, DERIVED | S-TT5 |
| S-TT6 | "Ticket type responses include `seated: true` or `false`." Checked on create, member detail, public detail and PATCH | SPEC | S-TT6 |
| S-TT7 | "For seated types, `remaining` is the number of available seats." | SPEC, B8 | S-TT7, also S-S4, S-S5, S-S6, S-E4, S-R2, S-R3 |
| S-TT8 | "PATCH with `seats` or `quantity` on a seated ticket type returns 400." Also with the current quantity, and mixed with another field; nothing changes | SPEC, DERIVED (no side effect) | S-TT8 (5 cases) |
| S-TT9 | Other fields still change on a seated type | DERIVED | S-TT9 |

## Seat map (`tests/seats/seat-map.test.mjs`, `tests/seats/seat-status.test.mjs`)

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| S-M1 | "Anyone, for published events": no token and a stranger's token both get 200 `{items, next_cursor}` of `{label, status}` | SPEC, B7 | S-M1 |
| S-M2 | "In the order they were created"; "Responses use the label as it was created" | SPEC | S-M2 |
| S-M3 | Pagination: default `limit` 50; the cursor walks every seat once, in order | SPEC (pagination) | S-M3 |
| S-M4 | A `limit` over 100 is treated as 100 | SPEC (pagination) | S-M4 |
| S-M5 | `limit` 0, negative or not a number, and a cursor the server did not issue: 400 | SPEC (pagination), D8 | S-M5 (4 cases) |
| S-M6 | A cursor from another ticket type's seat map is 400 | D7 | S-M6 |
| S-M7 | A cursor from another list is 400 | D7 | S-M7 |
| S-M8 | A draft event: 404, also for its owner | SPEC ("Draft and cancelled events return 404 on the public routes") | S-M8 |
| S-M9 | A cancelled event: 404 | SPEC (same rule) | S-M9 |
| S-M10 | Unknown event or ticket type: 404 | DERIVED | S-M10 |
| S-M11 | A ticket type of another event: 404 | DERIVED | S-M11 |
| S-M12 | An unseated ticket type: 200 with an empty list | ASSUMED (A1) | S-M12 |
| S-S1 | "`held` (in a pending order)" | SPEC | S-S1 |
| S-S2 | "`sold`" once paid | SPEC | S-S2 |
| S-S3 | A declined payment leaves seats held | DERIVED (D28: the hold is unchanged) | S-S3 |
| S-S4 | "Seats freed by a ... cancellation are available again" | SPEC | S-S4 |
| S-S5 | "Seats freed by a refund ... are available again" | SPEC | S-S5 |
| S-S6 | Cancelling the event frees every seat. The map is 404 then, so this is seen through the member view's `remaining`; void tickets keep their seat | SPEC (event cancellation), DERIVED | S-S6 |
| S-X1 | "Seats freed by ... expiry ... are available again" | SPEC | hold.expiry: S-X1 |

## Buying seats (`tests/seats/buy.test.mjs`, `buy-errors.test.mjs`, `idempotency.test.mjs`)

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| S-B1 | "An order line for a seated ticket type sends `seats` ... Its `quantity` is the number of seats." Total is seats times price | SPEC | S-B1 |
| S-B2 | "Each ticket of a seated type has a `seat` label." One ticket per seat, on pay and on order read | SPEC, D24 | S-B2 |
| S-B3 | "Orders match them, ignoring case. Responses use the label as it was created." Tickets, `/api/me/tickets` and the map | SPEC | S-B3 |
| S-B4 | A mixed order works; "Tickets of unseated types have `seat: null`." | SPEC | S-B4 |
| S-B5 | Unseated-only order tickets have `seat: null` | SPEC | S-B5 |
| S-B6 | Two lines of one seated type with different seats are added together | SPEC (lines added together) | S-B6 |
| S-B7, S-B8 | "`max_per_order` counts seats", in one line and across lines; a refused order holds nothing | SPEC, B8 | S-B7, S-B8 |
| S-B9 | A free seated order is `paid` at once and its seats are sold | SPEC (free orders), D24 | S-B9 |
| S-E1 | "Sending `quantity` for a seated type, `seats` for an unseated one, an unknown label, or the same seat twice in one order returns 400 `validation_error`." Twice covers another case and two lines. Also an empty list, a non-list, a non-string seat, and a line with neither; nothing held | SPEC, DERIVED (last four, no side effect) | S-E1 (11 cases) |
| S-E2 | "If any requested seat isn't available ... 409 `seat_unavailable`" (held) | SPEC | S-E2 |
| S-E3 | Same for a sold seat, asked in another case | SPEC | S-E3 |
| S-E4 | "... nothing is held" (checked on the map and `remaining`) | SPEC | S-E4 |
| S-E5 | Nothing is held on the unseated line of a refused mixed order | SPEC (all-or-nothing) | S-E5 |
| S-E6 | Every seat taken is `seat_unavailable` | DERIVED (B4) | S-E6 |
| S-E7 | A 400 comes before `seat_unavailable` | D1 | S-E7 |
| S-E8 | A buyer's own held seat is not available to their second order | DERIVED | S-E8 |
| S-E9 | A refused seat order does not use up its key | SPEC (idempotency), D26 | S-E9 |
| S-I1 | "For idempotency, the order of seats in a line doesn't make a body different." Replay, one order, map unchanged | SPEC | S-I1 |
| S-I2 | Seats split across lines differently replays | SPEC ("how lines are split doesn't make a body different"), D26 | S-I2 |
| S-I3, S-I4 | The same key with different seats is 409 `idempotency_conflict`, nothing new held | SPEC | S-I3, S-I4 |
| S-I5 | A replay returns the original even though its seats are now taken | D25 | S-I5 |
| S-I6 | Concurrent requests with one key and the same seats in either order make one order | SPEC | S-I6 |

## Seats and other features (`tests/seats/features.test.mjs`, `hold.expiry.test.mjs`)

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| S-F1 | Waitlist "works as before": a type with no seat left can be joined | SPEC | S-F1 |
| S-F2 | "A freed seat goes to the first person in line, as a pending order for that seat." The map shows it held; paying gives that seat; the second in line gets nothing | SPEC, D34 | S-F2 |
| S-F3 | Two seats freed, one in line: one held for them, one available | SPEC ("each released unit promotes one person") | S-F3 |
| S-F4 | A refund frees the seat to the first in line | SPEC | S-F4 |
| S-X2, S-X3 | Expiry frees the seat to the first in line; a promoted seat order that expires with nobody left frees the seat | SPEC | hold.expiry: S-X2, S-X3 |
| S-F5 | "CSV import: rows for a seated ticket type are invalid and reported in `errors`." Other rows import; no seat used | SPEC, D36 | S-F5 |
| S-F6 | "Check-in ... show[s] each ticket's seat" | SPEC | S-F6 |
| S-F7 | Attendee lists show each ticket's seat; `null` for an unseated ticket | SPEC | S-F7 |
| S-F8 | "The export gains a `seat` column after `ticket_type`." Exact header and each ticket's seat | SPEC | S-F8 |
| S-F9 | "Transfers: a transferred ticket keeps its seat." Skips while the transfer route answers 404 | SPEC | S-F9 |
| S-S5 | A refund frees the seat | SPEC | S-S5 |

## Races (`tests/seats/races.test.mjs`, 10 rounds each)

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| S-R1 | "A seat is never held or sold twice ... every request gets a normal response, never a 500 or a timeout." 20 buyers, one seat: one 201, nineteen 409 `seat_unavailable`, each under 5 s | SPEC | S-R1 rounds 1 to 10 |
| S-R2 | "When orders asking for overlapping seats arrive at the same moment, each seat goes to at most one of them." Sets A1 A2, A2 A3, A3 A1 (6 buyers): exactly one wins, only its seats are held, the third seat is still buyable | SPEC, DERIVED (exactly one: see A4) | S-R2 rounds 1 to 10 |
| S-R3 | 100 buyers, one random seat each, 50 seats: no seat in two orders, every seat asked for went to one order, the paid tickets' seats equal the map's sold seats, `remaining` agrees | SPEC, DERIVED | S-R3 rounds 1 to 10 |

## Not tested, and why

- Team rules on the seat map: B7 says the map is a public route, unaffected by teams. There is nothing team-specific to check.
- Who holds a seat: the map shows only `label` and `status`, so nothing about the holder is asserted.
- The 5,000-seat type's map in full: covered by pagination on 120 and 130 seats instead, to keep the file fast.
- Seat map after event cancellation: the route is 404 for a cancelled event, so "available again" after cancellation is checked through `remaining` (S-S6).
- Non-ASCII letters in labels (for example `É1`): see A2.
- Order line shape: whether an order item lists its seats is not defined, so it is not asserted.
- Promo codes, fees and tax, and transfers in general belong to other writers. Only "a transferred ticket keeps its seat" is here.

## ASSUMED

- A1: The seat map of an unseated ticket type on a published event is `200` with an empty list. The addendum's route has no condition on the type being seated, and the type exists, so 404 does not fit; it has no seats, so the list is empty (S-M12).
- A2: "Letters" means ASCII letters. Nothing checks non-ASCII letters either way.
- A3: Labels are unique ignoring case at creation (S-TT4), because orders match them ignoring case and could not tell `A1` from `a1` apart. The addendum says "unique within the ticket type" without naming case.
- A4: In the overlapping race (S-R2) exactly one order wins, not "at most one". If none won, no seat was ever taken, so a 409 `seat_unavailable` would be false. The same reasoning backs "every seat asked for went to one order" in S-R3.
- A5: An empty `seats` list, a non-list `seats`, a non-string label and a seated line with neither `seats` nor `quantity` are 400 `validation_error` (S-E1). The addendum lists other 400s; these follow from "any 400 without a more specific code".
- A6: A void ticket keeps its `seat` label (S-S6), since "each ticket of a seated type has a `seat` label".
- A7: A seat label sent in another letter case under the same idempotency key is not tested: whether it is "the same body" is not settled.
- A8: PATCH with `seats` on an unseated ticket type is not tested: the addendum only names seated types.
