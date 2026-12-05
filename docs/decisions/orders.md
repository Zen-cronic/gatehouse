# Decisions: orders

Judgment calls made while building orders, payments, idempotency, expiry and waitlist promotion (`src/modules/orders/`). `SPEC.md` and section A of `DECISIONS.md` (D1, D24 to D30, D34) win wherever they speak; these fill what they leave open.

## Creating an order

| Id | Open point | Our call | Why |
|---|---|---|---|
| H1 | Where the idempotency checks sit among the others | After the 401, the 404 for the event and the shape of the body: a request seen before with the same key and body is answered with its stored response at once, before any lookup. A key that was used for a different request is 409 `idempotency_conflict` after the 400s that come from lookups (unknown ticket type, `max_per_order_exceeded`) and before `sales_closed` and `sold_out`. | D25 puts the replay first so it survives later changes; D1 puts every 400 before a 409 |
| H2 | A replay for an event that has since been cancelled | Only an exact repeat of a request that created an order there gets the stored 201 again. Every other order request to that event is a 404, whatever its body: no key, a new key, another user's key, the same key with a different body. One edge is left: the stored key with a body that fails validation is 400, because the body is checked before the handler can compare it; it tells the caller nothing they did not send. | The spec promises the original response for a repeated request; D1 keeps the 404 for everything new |
| H3 | What a replay returns | The stored first response, byte for byte in meaning: the order as it was then (for example `pending` with no tickets), whatever has happened to it since. | D26 |
| H4 | `items` | At least one line; the 1 MiB body limit is the only limit on how many. Lines for the same ticket type are added together first, so an order split into many lines is the same order. `quantity` is any whole number from 1 up, however large (2^53 and beyond included); a merged quantity above the ticket type's `max_per_order` is 400 `max_per_order_exceeded`. A quantity that is not a positive whole number is 400 `validation_error`, and so is a ticket type that does not exist or belongs to another event, checked before `max_per_order`. | The spec's codes; "the same items split differently are the same request" |
| H5 | An order with free and paid lines | The total decides: above 0 the order is `pending` and every ticket, the free ones included, is issued at payment. Only a total of 0 is created `paid`. | D24 speaks of the order total |
| H6 | `expires_at` | The database clock at the insert plus `ORDER_HOLD_SECONDS`, rounded up to the whole second the column keeps. A hold therefore lasts at least the configured time and less than a second more. A paid order keeps the value it had while pending; a free order has `null`. | F17; the value shown is the value enforced, and a hold is never shorter than configured |
| H7 | Ticket holder | `holder_email` is the buyer's email and `holder_name` the buyer's name, both as they are when the tickets are issued. | The spec gives the email; the attendee search needs a name |
| H8 | Lapsed holds at checkout | Before stock is reserved, the lapsed holds on the ordered ticket types are expired and released in the same transaction (waitlist first). If a lapsed order also holds a ticket type the request has not locked, the transaction starts again once, with every ticket type of the event locked; an order holds ticket types of one event only, so nothing is out of reach then. | D29: a new order must see the stock as it is at that instant |
| H24 | The clock for the sales window | Read after the ticket type locks are held, not when the request started to wait for them. | A unit released after `sales_end` must not be sold by a request that began before it |
| H25 | A free unit beside people waiting | A release serves the waitlist at once, at any time before the event starts, whatever the ticket type's own sales window (D34). A free unit can still sit beside people waiting in two rare cases: it was released after the event's start and an edit then moved the start into the future, or its promotion was rolled back with the checkout that made it. So a checkout first serves the waitlist of each ticket type it orders, and a loop that runs every second gives free units of published events that have not started to the people waiting. A walk-in never takes a unit owed to someone waiting. | "Released inventory goes back on public sale only when the waitlist is empty" |
| H28 | The size of one order | At most 10,000 tickets over all its lines (`MAX_TICKETS_PER_ORDER`). More is 400 `validation_error`, checked after `max_per_order` and before anything is reserved. Ten ticket types at the highest `max_per_order` (1,000) still fit; the response and a stored replay stay near 4 MB and the tickets are one insert of about a second. | Without a bound a valid order over many ticket types could need a response the server cannot write, and a payment could commit with no answer |

## Idempotency keys

| Id | Open point | Our call | Why |
|---|---|---|---|
| H9 | Fingerprint | SHA-256 of the method, the exact path and the whole normalised body (object keys sorted; order lines merged and sorted). The same key on another event is therefore a different request: 409. | D26 |
| H10 | Requests in flight with the same key | The second waits on the key's primary key until the first commits or rolls back. After a commit it gets the stored response; after a rollback it does the work itself. | "Concurrent requests with the same key must still produce exactly one order", and never a 500 |
| H11 | Retention | A key is kept for 48 hours and then removed by a loop that runs every minute. A key that is still in the table counts, even a little past 48 hours. | D26 |

## Paying and cancelling

| Id | Open point | Our call | Why |
|---|---|---|---|
| H12 | Order of checks on pay | The card value (400 `invalid_card`), then the order's state and hold (409 `invalid_order_state`), then the decline (402). The declined card on a paid or lapsed order is a 409. | D1 |
| H13 | The card number in the process | It is compared inside the body schema and replaced there by `approved`, `declined` or `invalid`. No handler, query, error message or log line ever holds it. The order keeps `card_last4` of the card that paid; a decline stores nothing. | "Never store or log the full card number" |
| H14 | A lapsed hold met by pay or cancel | The answer is 409, and the order is expired and its stock released in that same request instead of waiting for the sweeper. | D29 |
| H15 | A member of the event's org who is not the buyer | 403 on pay and cancel whatever the body or the order's state. A member who is the buyer may pay and cancel. | The spec's permission table; D1 |
| H26 | Paying for an order of a cancelled event | 409 `invalid_order_state`, checked under the event lock, whether or not the order has been cancelled yet. | Nothing is sold for a cancelled event |

## Expiry and the waitlist

| Id | Open point | Our call | Why |
|---|---|---|---|
| H16 | Sweeper | Every 200 ms, up to 200 orders a pass and again at once while a pass is full. Each order is expired in its own transaction, which checks the row again under its lock. | D29 asks for at least once a second; short transactions do not hold up checkout |
| H17 | Clock | Every expiry comparison uses the database's `statement_timestamp()`, not the transaction start, so time spent waiting for a lock cannot let a lapsed hold through. | D29 |
| H18 | A free promotion | A promoted order for a ticket type priced 0 is created `paid` with its ticket. It queues both `waitlist.promoted` and `order.paid`. | The spec's waitlist rule; D24 says a free order fires `order.paid` |
| H19 | Limits on a promotion | One ticket per person per released unit. `max_per_order` and the person's other orders are not looked at. The entry is removed when the order is made, so a promoted person can join again later. | The spec's waitlist rules |
| H20 | Event lock | Every order transaction first takes a place in a line for its event (an advisory lock, shared) and then a shared lock on the event row. A cancellation, publish or edit of the event takes the same line exclusively. The line is first come, first served, so a change to the event waits only for the transactions already running, however many orders keep arriving, and runs strictly before or after each of them. | No order, payment or promotion can land on an event while it is being cancelled, and a cancellation cannot be kept waiting by a stream of orders (shared row locks alone let it starve) |

## Reading

| Id | Open point | Our call | Why |
|---|---|---|---|
| H21 | Lists | `GET /api/me/orders`, `GET /api/me/tickets` and `GET /api/orgs/{orgId}/orders` take `limit` and `cursor` only. They have no filters, so there is nothing more to bind a cursor to than the path. | The spec lists none |
| H22 | `GET /api/me/tickets` | Every ticket whose `holder_email` is the caller's email, in every status, tickets from a CSV import included. | The spec's wording |
| H23 | Tickets on an order | `GET /api/orders/{orderId}` returns the order's tickets in every status (void ones too), with codes, to the buyer and to the org's owner and staff. | D30 |
| H27 | Order detail under concurrent change | The order's status and its tickets are read by one statement, so the answer is one moment of the database: never `pending` with tickets, never `paid` without. That same statement checks that the caller is the buyer, or still a member of the event's org who may see the event; if not, 404. A member removed from the org or from a team while the request runs never receives ticket codes. | D24, D30 |
| H34 | Teams (Addendum A, rules 8 and 9) | The org order list holds only orders of events the caller may see, filtered inside the list's statement so pages are full and cursors hold. `GET /api/orders/{orderId}`, pay and cancel are 404 for a member of the event's org who may not see the event and is not the buyer; a member who may see it but did not buy still gets 403 on pay and cancel. The buyer's own order is never hidden by teams. The conditions come from `src/shared/access.ts` (`coveredEventsSql`); this module has no team query of its own. | A10 |

## Known and left as they are

| Id | Case | Why it stays |
|---|---|---|
| H29 | A checkout that serves the waitlist and then fails (for example `sold_out`) rolls that promotion back with itself; the catch-up loop makes it again within about a second. | Keeping the promotion would need a second transaction in the middle of a checkout; since D34 changed this can only happen for a unit released after the event's start whose start was then moved |
| H30 | A CSV import that arrives within one catch-up interval of an edit that moves a started event's start into the future can take a unit that was released after the old start, ahead of the waitlist. | Same rare window; imports are an organiser's own action on their own event |
| H31 | A key stored before migration 0200 replays with the key order `jsonb` gave it, not the order it was first sent in. | Nothing was deployed before the migration |
| H32 | The guard in `payOrder` that refuses an order of a cancelled event cannot be reached over HTTP any more: the cancellation changes the event and cancels its pending orders in one transaction, behind the same event lock. | Kept as a second line in case a cancel handler ever leaves an order pending |
| H33 | Two waitlist joins, or a join and a ticket type edit, that meet lapsed holds spanning several ticket types. | Fixed, not left: both callers lock every ticket type of the event in ascending id before the release (the join on its second try), so nothing is out of reach and no lock is taken out of order |

