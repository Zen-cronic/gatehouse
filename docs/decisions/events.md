# Decisions: events

Judgment calls made while building events, ticket types, time zones and the public event routes (`src/modules/events/`). `SPEC.md` and section A of `DECISIONS.md` (D7, D16 to D23, D33, D34) win wherever they speak; these fill what they leave open.

## Time zones and local times

| Id | Open point | Our call | Why |
|---|---|---|---|
| V1 | What counts as an IANA name (D19) | The name must look like one (segments of letters, digits, `_`, `-` and `+`, separated by `/`, each starting with a capital letter), be known to the runtime's time zone data, and be written in the runtime's own casing. Aliases (`Asia/Calcutta`, `US/Eastern`) and the legacy names in the IANA database (`UTC`, `EST`, `Etc/GMT+5`) are accepted. Raw offsets (`+05:00`, `-05`, `+0530`), `UTC+5`, `GMT-4`, bare city names and a known name in the wrong case (`america/toronto`) are 400 `validation_error`. | `Intl` alone accepts offsets and ignores case, so it is not a validator on its own |
| V2 | How a local time becomes UTC | The zone's offset is read with `Intl` one day before, at and one day after the wall-clock time. Each offset gives a candidate instant, kept only when the zone's offset at that instant is the same offset. No candidate: 400 `invalid_local_time`. Two: the earlier one (D18's fall-back rule). | No time zone dependency; works for 30 and 45 minute offsets and Lord Howe's 30 minute shift, because real zones change offset at most once in 48 hours |
| V3 | Range of local times | Years 0001 to 9999. A UTC instant that falls outside years 1 to 9999 after conversion is 400 `validation_error`. | The response format (D3) has four-digit years |
| V4 | Which error first on create and PATCH | The body's shape (400), then the zone conversion of the start, then of the end (400 `invalid_local_time`), then end after start (400 `validation_error`), then the 409s. | D1 and D23: every 400 before any 409 |
| V5 | When UTC times are recomputed on PATCH | Only when `timezone`, `starts_at_local` or `ends_at_local` is sent. Then all three are merged with the stored values and checked together (D22). Otherwise the stored instants are kept. | A title edit must not fail because a zone's rules changed since the event was created |

## Ticket types

| Id | Open point | Our call | Why |
|---|---|---|---|
| V6 | `quantity_below_sold` and lapsed holds | The check is `quantity < held + sold` on the locked row. A hold whose order has expired counts until the expiry sweeper releases it, at most about a second later. | The counters are the one source of stock (E3); releasing holds belongs to the orders module |
| V7 | Raising `quantity` | In the same transaction, after the update, the stock seam's `stockIncreased` is called so the waitlist is served first (D34). The response is read after that, so `remaining` shows what the waitlist took. | D34 |
| V8 | Routes the spec does not list | There is no route to list, read or delete a single ticket type. They are read through the event detail. | The spec's table has none; D5 makes other routes 404 |
| V9 | Order of checks on PATCH | Body shape (400), merged sales window (400), `event_cancelled` (409), `quantity_below_sold` (409). | D22, D23 |

## Events

| Id | Open point | Our call | Why |
|---|---|---|---|
| V10 | Publishing a published event | Returns the stored event without looking at its ticket types. | "Returns 200 and changes nothing" |
| V11 | `?org=` on the public list | Matched exactly against the slug (no case folding), at most 100 characters. A repeated `org` parameter is 400 `validation_error`. The value is part of the cursor binding (D7). | Slugs are stored lower-case only (D13), so another spelling names no org |

## Concurrency

| Id | Open point | Our call | Why |
|---|---|---|---|
| V12 | Locks | A change to the event itself (PATCH, publish, cancel) locks the event row `FOR NO KEY UPDATE`. Creating or editing a ticket type locks the event row `FOR SHARE`, then the ticket type row `FOR UPDATE`. The event row is always taken before its ticket types. | A ticket type cannot be added or edited while the event is being cancelled or published; NO KEY UPDATE still lets orders and tickets that reference the event be written |
| V13 | Two cancels at once | The second waits for the first's lock, then sees `cancelled` and gets 409 `event_cancelled`. | The cancel effects run exactly once |
| V14 | Cancellation effects | The cancel route runs one transaction: lock, set `cancelled`, call the handler registered with `setEventCancelHandler` (orders, tickets, refunds, ledger, waitlist), then enqueue `event.cancelled` with `{event}`. The handler is a no-op until another module registers one. | D33 says `event.cancelled` comes last; one transaction means the effects and the status commit together |
