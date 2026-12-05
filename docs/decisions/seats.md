# Decisions: reserved seats

Judgment calls made while building reserved seats (Addendum B, part 3; `src/modules/seats/`, migration `0720`). `SPEC.md` and section C of `DECISIONS.md` (B4, B8, B11) win wherever they speak; these fill what they leave open.

## How a seat is stored and held

| Id | Open point | Our call | Why |
|---|---|---|---|
| SE1 | What a seat is | A row of `seats` per label: the label as created, its lower-case key (unique within the ticket type), its position in the list it was created from, a status, and the order and ticket that hold it. The row is the seat's one holder slot, so two holders cannot be stored. A unique index allows one live ticket per seat on top of that. | "A seat is never held or sold twice" should not rest on code alone |
| SE2 | The source of `remaining` for a seated type | The ticket type's `held` and `sold` counters, as for an unseated type. They are not derived from the seat rows. Every change to seat rows happens in the transaction that changes the counters, by the same number, and each seat operation checks that number and throws when it differs, which rolls the whole transaction back. | Everything that already reads stock (the event detail without lapsed holds, the waitlist join, the promoter, the catch-up loop, the quantity check) keeps working unchanged and reads one row instead of counting up to 5,000. The seat rows answer "which seat", the counters answer "how many" |
| SE3 | Locks | No new lock level. A seat row is read for update or written only by a transaction that holds the row lock of the seat's ticket type, which every order, payment, cancel, expiry, refund, promotion and event cancellation already takes in ascending ticket type id. Within a statement the seat rows are locked in ascending position, and ticket types are worked in ascending id. | Orders for one ticket type already run one after the other, so overlapping seat orders cannot deadlock or wait on each other in a cycle; the fixed seat order is a second line of defence |
| SE4 | Which seats a release frees | The stock seam does not name seats. `releaseStock` lowers the counter and, for a seated type, frees the seats whose holder is gone: held seats whose order is no longer pending, or sold seats whose ticket is void. The number freed must equal the units released. | Cancel, request-time expiry, the sweeper, refunds and event cancellation all end in `releaseStock`, so none of them needed a change and none can forget a seat |
| SE5 | The seat a waitlist promotion gets | The free seat with the lowest position. When several seats are freed at once they go down the line in seat order. A promoted order is for one seat (D34). | "A freed seat goes to the first person in line, as a pending order for that seat" |
| SE6 | Lapsed holds | A seat held by a lapsed order is released in the same request-time step as the counter (`releaseLapsedHolds`), before a new order claims seats, and to the waitlist first. The seat map releases lapsed holds before it reads, and shows a hold that lapsed in the instant after as `available` unless someone is waiting. | D29 |

## Requests and responses

| Id | Open point | Our call | Why |
|---|---|---|---|
| SE7 | Letters in a label | ASCII letters, digits and hyphens. Any other letter is 400. A single hyphen is a label. | Case folding is exact for ASCII only; the spec's examples are ASCII |
| SE8 | An order item | Either `quantity` or `seats`. Both, neither, one ticket type asked for both ways, and a seat named twice anywhere in the order (in any letter case) are 400 `validation_error`, checked before anything is looked up. A text that cannot be a label is refused the same way as an unknown label. Lines of seats for one ticket type are added together. | "Sending `quantity` for a seated type, `seats` for an unseated one, an unknown label, or the same seat twice in one order returns 400" |
| SE9 | Order of the checks | With the other 400s: seats for an unseated type or quantity for a seated one, then an unknown label, then `max_per_order_exceeded`. `seat_unavailable` is with the stock errors, after `idempotency_conflict` and `sales_closed` (B4). In an order with several lines the first line in ascending ticket type id that cannot be filled decides between `sold_out` and `seat_unavailable`. | D1, B4 |
| SE10 | Idempotency | The seats of a line are compared as a sorted list of lower-case keys. A line by quantity is fingerprinted exactly as before, so keys stored before this change still replay. | "The order of seats in a line doesn't make a body different" |
| SE11 | Seats on an order | An order item of a seated line also has `seats`: the labels as created, in seat order. Items of unseated lines are unchanged. The list stays on the order after it is cancelled, expires or is refunded. | A promoted buyer has to know which seat their pending order is for before paying |
| SE12 | The seat on a ticket | `seat` is on every ticket object (order responses, the caller's ticket list, attendee items, check-in, webhook payloads): the label as created, or null. A void ticket keeps its seat. A transfer does not touch it. | "Each ticket of a seated type has a `seat` label. Tickets of unseated types have `seat: null`" |
| SE13 | The seat map of an unseated type | 200 with an empty list. A draft, a cancelled event, an unknown id and a ticket type of another event are 404. Items have `label` and `status` only. | The type exists and has no seats; nothing about a holder is public |
| SE14 | PATCH | `quantity` on a seated type is 400 even when it equals the seat count. `seats` is not a field of PATCH for any ticket type, so it is 400 as an unknown field. | "PATCH with `seats` or `quantity` on a seated ticket type returns 400" |
| SE15 | CSV import and export | An import row whose ticket type is seated is reported in `errors`; the other rows are imported. The export has the `seat` column after `ticket_type` for every event, empty for tickets of unseated types; a label that starts with a hyphen gets the leading apostrophe of D37. | The addendum; D37 |

## Code layout

| Id | Open point | Our call | Why |
|---|---|---|---|
| SE16 | Who calls the seat code | `src/modules/seats/store.ts` and `labels.ts` depend on no other module, and the order flow and the ticket type routes import those two files directly. `src/modules/seats/index.ts` (the seat map) imports the orders module for the lapsed-hold release. The stock seam reaches the seat release through `setSeatReleaser`, as it reaches the waitlist through `setWaitlistPromoter`. | Keeps the import graph free of cycles and the unseated path reading as before |
