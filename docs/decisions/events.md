# Decisions: events

Judgment calls made while building events, ticket types, time zones and the public event routes (`src/modules/events/`). `SPEC.md` and section A of `DECISIONS.md` (D7, D16 to D23, D33, D34) win wherever they speak; these fill what they leave open.

## Time zones and local times

| Id | Open point | Our call | Why |
|---|---|---|---|
| V1 | What counts as an IANA name (D19) | A name is accepted only when it is one of the zone or link names of the IANA time zone database, spelled exactly as there (the list of tzdata 2026f is in `timezone.ts`, plus any newer zone the runtime lists), and the runtime knows it. Accepted legacy names are exactly the ones IANA itself keeps as zones or links: `UTC`, `GMT`, `UCT`, `Universal`, `Zulu`, `Greenwich`, `EST`, `MST`, `HST`, `EST5EDT`, `CST6CDT`, `MST7MDT`, `PST8PDT`, `CET`, `EET`, `MET`, `WET`, `Etc/*`, and the `backward` links such as `US/Eastern` and `Asia/Calcutta`. Refused with 400 `validation_error`: abbreviations the runtime knows but IANA does not (`PST`, `IST`, `CEST`), ICU's `SystemV/*` names, `Factory` (not a place), raw offsets (`+05:00`, `-05`, `UTC+5`, `GMT-4`), and a listed name in another case (`america/toronto`, `Asia/KOLKATA`). | `Intl` alone accepts offsets, abbreviations and any case, so it is not a validator; the IANA list is the definition D19 names. `PST` is refused because it is not in that list, and the runtime maps it to a zone that observes daylight time |
| V2 | How a local time becomes UTC | The zone's offset is read with `Intl` one day before, at and one day after the wall-clock time. Each offset gives a candidate instant, kept only when the zone's offset at that instant is the same offset. No candidate: 400 `invalid_local_time`. Two: the earlier one (D18's fall-back rule). | No time zone dependency; works for 30 and 45 minute offsets and Lord Howe's 30 minute shift, because real zones change offset at most once in 48 hours |
| V3 | Range of local times | Years 0001 to 9999. A UTC instant that falls outside years 1 to 9999 after conversion is 400 `validation_error`. | The response format (D3) has four-digit years |
| V4 | Which error first on create and PATCH | The body's shape (400), then the zone conversion of the start, then of the end (400 `invalid_local_time`), then end after start (400 `validation_error`), then the 409s. | D1 and D23: every 400 before any 409 |
| V5 | When UTC times are recomputed on PATCH | Only when `timezone`, `starts_at_local` or `ends_at_local` is sent. Then all three are merged with the stored values and checked together (D22). Otherwise the stored instants are kept. | A title edit must not fail because a zone's rules changed since the event was created |

## Ticket types

| Id | Open point | Our call | Why |
|---|---|---|---|
| V6 | `quantity_below_sold` and lapsed holds | A hold stops counting the moment its order's `expires_at` passes (D29). A ticket-type PATCH locks the event, then this ticket type and any other ticket type that a lapsed order shares with it (ascending id, the orders module's lock order), calls the orders module's `releaseLapsedHolds`, and only then compares `quantity` with `held + sold`. Reads (the member and public detail, and PATCH responses) leave out of `remaining` any hold that has lapsed but is not yet released. | D29: the answer must be right at request time, not after the next sweep |
| V7 | Raising `quantity` | In the same transaction, after the update, the stock seam's `stockIncreased` is called so the waitlist is served first (D34). The ticket type stays locked until commit, so an order placed at the same moment sees the units only after the waitlist has taken them. The response is read after that, so `remaining` shows what the waitlist took. | D34 |
| V8 | Routes the spec does not list | There is no route to list, read or delete a single ticket type. They are read through the event detail. | The spec's table has none; D5 makes other routes 404 |
| V9 | Order of checks on PATCH | Body shape (400), merged sales window (400), `event_cancelled` (409), `quantity_below_sold` (409). | D22, D23 |

## Events

| Id | Open point | Our call | Why |
|---|---|---|---|
| V10 | Publishing a published event | Returns the stored event without looking at its ticket types. | "Returns 200 and changes nothing" |
| V15 | A body on publish and cancel | These routes take no body. No body, only whitespace, or `{}` is accepted; malformed JSON, any field, or a value that is not an object is 400 `validation_error`, checked after 401, 404 and 403 and before anything changes. | D2, D6: unexpected fields and bad JSON are a 4xx |
| V16 | Event detail consistency | The event and its ticket types are read in one repeatable-read transaction, so a detail never mixes two moments. An event that left the caller's view between the access check and that read is a 404. | One response, one snapshot |
| V11 | `?org=` on the public list | Matched exactly against the slug (no case folding), at most 100 characters. A repeated `org` parameter is 400 `validation_error`. The value is part of the cursor binding (D7). | Slugs are stored lower-case only (D13), so another spelling names no org |

## Concurrency

| Id | Open point | Our call | Why |
|---|---|---|---|
| V12 | Locks | A change to the event itself (PATCH, publish, cancel) locks the event row `FOR NO KEY UPDATE`. Creating or editing a ticket type locks the event row `FOR SHARE`, then the ticket type row `FOR UPDATE`. The event row is always taken before its ticket types. | A ticket type cannot be added or edited while the event is being cancelled or published; NO KEY UPDATE still lets orders and tickets that reference the event be written |
| V13 | Two cancels at once | The second waits for the first's lock, then sees `cancelled` and gets 409 `event_cancelled`. | The cancel effects run exactly once |
| V14 | Cancellation effects | The cancel route runs one transaction: lock, set `cancelled`, call the handler registered with `setEventCancelHandler` (orders, tickets, refunds, ledger, waitlist), then enqueue `event.cancelled` with `{event}`. The handler is a no-op until another module registers one. | D33 says `event.cancelled` comes last; one transaction means the effects and the status commit together |
