# Click-through of the live demo

The web app at https://gatehouse-web.onrender.com is a client built on this API; the API at https://gatehouse-api-tyeo.onrender.com/api is the graded submission. Every step below names the API call behind it, so an automated reviewer can follow the site or check the same thing with HTTP alone (the site forwards `/api/...` to the API). Both run on a free tier: the first request after idle can take up to a minute.

Paths below are relative to `/api`. `{org}`, `{event}`, `{order}`, `{ticket}` and `{type}` are ids taken from earlier responses. Exact bodies and responses are in `docs/openapi.yaml`.

## Walkthrough

1. Browse the catalog. Open `/#/` (the home page). The visitor sees the published events.
   API: `GET /events` (public, no sign-in) answers `200` with `items`.

2. Open an event. Click an event card. The visitor sees the ticket types with price, service fee and tax.
   API: `GET /events/{event}` answers `200` with `event` and `ticket_types`.

3. Sign up and sign in. Open `/#/signup`, then `/#/login`.
   API: `POST /auth/register` and `POST /auth/login` (email, password); `POST /auth/logout` signs out.

4. Buy a free ticket. On a free ticket type, choose a quantity and confirm. The ticket then shows in the wallet at `/#/tickets`.
   API: `POST /events/{event}/orders` with `key` (idempotency key) and `items: [{ticket_type_id, quantity}]`; the wallet reads `GET /me/tickets`.

5. Buy a paid ticket. Choose a paid ticket type and confirm. The order page `/#/order/{id}` shows price, fee and tax, a timed reservation, and the button "Confirm test payment".
   API: `POST /events/{event}/orders` as above, then `POST /orders/{order}/pay`. The site sends no card for "Approve payment"; under "Test payment options", "Decline payment" sends `card_number: 4000000000000002`, which the API declines. "Cancel reservation" calls `POST /orders/{order}/cancel`. The order is read with `GET /orders/{order}`.

6. Apply a promo code, if the event shows a code field. Enter the code before confirming.
   API: the same `POST /events/{event}/orders` with `promo_code`. Errors the site shows: `invalid_promo_code`, `promo_code_exhausted`, `promo_code_already_used`.

7. Book a reserved seat. Open the seated event (Afterimage: Short Films) and pick seats on the seat map.
   API: the seat map reads `.../ticket-types/{type}/seats`; the order is `POST /events/{event}/orders` with `items: [{ticket_type_id, seats: ["A1"]}]`. A taken seat answers `seat_unavailable`.

8. Transfer a ticket. From the wallet `/#/tickets`, open a ticket and enter the recipient's email.
   API: `GET /tickets/{ticket}`, then `POST /tickets/{ticket}/transfer` with `to_email`. A ticket can move at most 3 times (`transfer_limit_reached`).

9. Switch to the host view. Open `/#/host`; a new organiser creates an organization at `/#/host/new`.
   API: `GET /orgs`, `POST /orgs`, `GET /orgs/{org}`, `GET /orgs/{org}/events`.

10. Create an event and a ticket type, then publish. From the host home, click "Create event", fill the form, add a ticket type, then publish.
    API: `POST /orgs/{org}/events` creates the event (a draft); then `POST /orgs/{org}/events/{event}/ticket-types` (`PATCH .../ticket-types/{type}` to edit), `POST /orgs/{org}/events/{event}/publish`; `POST .../cancel` cancels the event; `PUT .../cover` sets a cover image.

11. Promo codes (host). On an event's page, "Promo codes".
    API: `GET` and `POST /orgs/{org}/events/{event}/promo-codes`.

12. Attendee list and CSV export. Open the event's attendee list and export it.
    API: `GET /orgs/{org}/events/{event}/attendees` (CSV when asked for `text/csv`); `POST .../attendees/import` imports a list.

13. Check a ticket in at the door. Open the event's door page and enter the ticket code.
    API: `POST /orgs/{org}/events/{event}/check-in` with `code`. A second check-in of the same code is refused.

14. Refund an order. In the host orders list, open an order and refund it.
    API: `GET /orgs/{org}/orders`, then `POST /orgs/{org}/orders/{order}/refunds`.

15. View the ledger. Open "Latest transactions".
    API: `GET /orgs/{org}/ledger?limit=30`, with `cursor` for older pages.

16. Members and teams. Open "Organization members" and the teams page.
    API: `GET`/`POST /orgs/{org}/members`, `PATCH`/`DELETE /orgs/{org}/members/{user}`; `GET /orgs/{org}/teams`, `GET /orgs/{org}/teams/{team}/members`; moving an event to a team is `PATCH /orgs/{org}/events/{event}` with `team_id`.

17. Join a waitlist. On a sold-out ticket type, join the waitlist; when a unit is freed the first person waiting gets a pending order to pay.
    API: `POST /events/{event}/ticket-types/{type}/waitlist` to join, `DELETE` the same path to leave, `GET .../waitlist/me` for the caller's place.

## Not in the web app, API only

- `GET /me/orders` (the caller's orders with their tickets), `GET /me`.
- `PATCH /orgs/{org}/events/{event}/promo-codes/{promoId}` (edit a code's window or limit).
- `GET /events/{event}/cover` (the cover image itself).
- Webhooks: `POST`, `GET`, `DELETE /orgs/{org}/webhooks` and `GET /orgs/{org}/webhooks/{webhookId}/deliveries`. The site has a webhook screen, but on the public demo it registers a local address, which the API refuses by design (callback addresses must not be private, loopback or reserved); register a public `https` address through the API instead.

## Pages to endpoints

| Site path | Endpoints |
|---|---|
| `/#/` | `GET /events` |
| event page | `GET /events/{event}`, `POST /events/{event}/orders` |
| `/#/signup`, `/#/login` | `POST /auth/register`, `POST /auth/login`, `POST /auth/logout` |
| `/#/order/{id}` | `GET /orders/{order}`, `POST /orders/{order}/pay`, `POST /orders/{order}/cancel` |
| `/#/tickets` | `GET /me/tickets`, `GET /tickets/{ticket}`, `POST /tickets/{ticket}/transfer` |
| `/#/host`, `/#/host/new` | `GET /orgs`, `POST /orgs`, `GET /orgs/{org}/events` |
| host event pages | `.../ticket-types`, `.../publish`, `.../cancel`, `.../promo-codes`, `.../attendees`, `.../check-in` under `/orgs/{org}/events/{event}` |
| host orders and ledger | `GET /orgs/{org}/orders`, `POST /orgs/{org}/orders/{order}/refunds`, `GET /orgs/{org}/ledger` |
| host members and teams | `/orgs/{org}/members`, `/orgs/{org}/teams` |

The same flow with curl is in [`WALKTHROUGH.md`](WALKTHROUGH.md); every route is in [`openapi.yaml`](openapi.yaml).
