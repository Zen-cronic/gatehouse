# Decisions: orders

Judgment calls made while building orders, payments, idempotency, expiry and waitlist promotion (`src/modules/orders/`). `SPEC.md` and section A of `DECISIONS.md` (D1, D24 to D30, D34) win wherever they speak; these fill what they leave open.

## Creating an order

| Id | Open point | Our call | Why |
|---|---|---|---|
| H1 | Where the idempotency checks sit among the others | After the 401, the 404 for the event and the shape of the body: a request seen before with the same key and body is answered with its stored response at once, before any lookup. A key that was used for a different request is 409 `idempotency_conflict` after the 400s that come from lookups (unknown ticket type, `max_per_order_exceeded`) and before `sales_closed` and `sold_out`. | D25 puts the replay first so it survives later changes; D1 puts every 400 before a 409 |
| H2 | A replay for an event that has since been cancelled | 404, like any request to that event. | D1: the 404 for a path resource comes before everything in the body or headers |
| H3 | What a replay returns | The stored first response, byte for byte in meaning: the order as it was then (for example `pending` with no tickets), whatever has happened to it since. | D26 |
| H4 | `items` | 1 to 100 lines. `quantity` is a whole number from 1 to 1,000,000; outside that, or not a number, is 400 `validation_error`. A merged quantity above the ticket type's `max_per_order` is 400 `max_per_order_exceeded`. A ticket type that does not exist or belongs to another event is 400 `validation_error`, checked before `max_per_order`. | The spec's codes; the shape limit only keeps sums small |
| H5 | An order with free and paid lines | The total decides: above 0 the order is `pending` and every ticket, the free ones included, is issued at payment. Only a total of 0 is created `paid`. | D24 speaks of the order total |
| H6 | `expires_at` | The database clock at the insert plus `ORDER_HOLD_SECONDS`, rounded to the whole second by the column. A paid order keeps the value it had while pending; a free order has `null`. | F17; the value shown is the value enforced |
| H7 | Ticket holder | `holder_email` is the buyer's email and `holder_name` the buyer's name, both as they are when the tickets are issued. | The spec gives the email; the attendee search needs a name |
| H8 | Lapsed holds at checkout | Before stock is reserved, the lapsed holds on the ordered ticket types are expired and released in the same transaction (waitlist first). If a lapsed order also holds a ticket type the request has not locked, the transaction starts again with that type locked, at most twice. | D29: a new order must see the stock as it is at that instant |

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

## Expiry and the waitlist

| Id | Open point | Our call | Why |
|---|---|---|---|
| H16 | Sweeper | Every 200 ms, up to 200 orders a pass and again at once while a pass is full. Each order is expired in its own transaction, which checks the row again under its lock. | D29 asks for at least once a second; short transactions do not hold up checkout |
| H17 | Clock | Every expiry comparison uses the database's `statement_timestamp()`, not the transaction start, so time spent waiting for a lock cannot let a lapsed hold through. | D29 |
| H18 | A free promotion | A promoted order for a ticket type priced 0 is created `paid` with its ticket. It queues both `waitlist.promoted` and `order.paid`. | The spec's waitlist rule; D24 says a free order fires `order.paid` |
| H19 | Limits on a promotion | One ticket per person per released unit. `max_per_order` and the person's other orders are not looked at. The entry is removed when the order is made, so a promoted person can join again later. | The spec's waitlist rules |
| H20 | Event lock | Every order transaction takes a shared lock on the event row first. An event cancellation, which changes that row, therefore runs strictly before or after it. | No order, payment or promotion can land on an event while it is being cancelled |

## Reading

| Id | Open point | Our call | Why |
|---|---|---|---|
| H21 | Lists | `GET /api/me/orders`, `GET /api/me/tickets` and `GET /api/orgs/{orgId}/orders` take `limit` and `cursor` only. They have no filters, so there is nothing more to bind a cursor to than the path. | The spec lists none |
| H22 | `GET /api/me/tickets` | Every ticket whose `holder_email` is the caller's email, in every status, tickets from a CSV import included. | The spec's wording |
| H23 | Tickets on an order | `GET /api/orders/{orderId}` returns the order's tickets in every status (void ones too), with codes, to the buyer and to the org's owner and staff. | D30 |
