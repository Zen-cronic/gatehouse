# Five-minute walkthrough

Checked against the spec; re-run at the docs pass. Every path, field and card number below comes from `SPEC.md` and `docs/openapi.yaml`. Every command was run against `main` on 2026-12-05 and answered as described.

Start the stack first (`docker compose up`, see `README.md`). The commands use `curl` and `jq`.

```sh
API=http://localhost:8080/api
curl -s $API/health                      # {"status":"ok"}
```

## 1. An organizer registers and logs in

```sh
curl -s -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"organizer@example.com","password":"correct-horse-1","name":"Organizer"}'

ORG_TOKEN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"organizer@example.com","password":"correct-horse-1"}' | jq -r .token)
```

Register answers `201 {user, token}` and login `200 {user, token}`.

## 2. Create an org

```sh
ORG_ID=$(curl -s -X POST $API/orgs -H "Authorization: Bearer $ORG_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Night Shows","slug":"night-shows"}' | jq -r .org.id)
```

The creator becomes the owner.

## 3. Create an event, add a ticket type, publish

```sh
EVENT_ID=$(curl -s -X POST $API/orgs/$ORG_ID/events -H "Authorization: Bearer $ORG_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Friday Show","description":"Doors at seven","timezone":"America/Toronto",
       "starts_at_local":"2027-06-11T19:00","ends_at_local":"2027-06-11T22:00"}' | jq -r .event.id)

TT_ID=$(curl -s -X POST $API/orgs/$ORG_ID/events/$EVENT_ID/ticket-types \
  -H "Authorization: Bearer $ORG_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"General","price_cents":2500,"quantity":100}' | jq -r .ticket_type.id)

curl -s -X POST $API/orgs/$ORG_ID/events/$EVENT_ID/publish -H "Authorization: Bearer $ORG_TOKEN"
curl -s $API/events/$EVENT_ID            # public detail, no token
```

The event is created as `draft`. Without `sales_start` and `sales_end`, sales are open until the event starts. `max_per_order` defaults to 10.

## 4. A second user orders

```sh
BUYER_TOKEN=$(curl -s -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"buyer@example.com","password":"correct-horse-2","name":"Buyer"}' | jq -r .token)

ORDER_ID=$(curl -s -X POST $API/events/$EVENT_ID/orders -H "Authorization: Bearer $BUYER_TOKEN" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: walkthrough-order-1' \
  -d "{\"items\":[{\"ticket_type_id\":\"$TT_ID\",\"quantity\":2}]}" | jq -r .order.id)
```

The order is `pending` and holds stock until `expires_at` (`ORDER_HOLD_SECONDS`, 600 by default). Sending the same request again with the same key returns the same answer and creates nothing.

## 5. Pay with the test card

```sh
curl -s -X POST $API/orders/$ORDER_ID/pay -H "Authorization: Bearer $BUYER_TOKEN" \
  -H 'Content-Type: application/json' -d '{"card_number":"4242424242424242"}'
```

`4242424242424242` succeeds. `4000000000000002` answers 402 `payment_declined` and the order stays `pending`.

## 6. Read the tickets

```sh
curl -s $API/me/tickets -H "Authorization: Bearer $BUYER_TOKEN"
curl -s $API/orgs/$ORG_ID/ledger -H "Authorization: Bearer $ORG_TOKEN"
```

The buyer sees two tickets, each with its own `code`. The owner's ledger shows one `payment` entry of 5000 cents.
