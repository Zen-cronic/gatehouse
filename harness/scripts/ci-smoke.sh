#!/usr/bin/env bash
# Smoke the public contract against a running stack, following docs/WALKTHROUGH.md:
# register, log in, create an org, an event and a ticket type, publish, order, pay, read
# the order. Fails on the first unexpected status. Prints statuses only, never tokens.
#
#   harness/scripts/ci-smoke.sh [BASE_URL]      default http://localhost:8080

set -euo pipefail
api="${1:-http://localhost:8080}/api"
run="$(date +%s)$$"
body="$(mktemp)"
trap 'rm -f "$body"' EXIT

# call <expected status> <method> <path> [token] [json]: the response body lands in $body
call() {
  local want="$1" method="$2" path="$3" token="${4:-}" data="${5:-}" code
  local args=(-s -o "$body" -w '%{http_code}' --max-time 15 -X "$method" "$api$path")
  [ -n "$token" ] && args+=(-H "Authorization: Bearer $token")
  [ -n "$data" ] && args+=(-H 'Content-Type: application/json' -d "$data")
  [ "$method" = POST ] && [[ "$path" == */orders ]] && args+=(-H "Idempotency-Key: smoke-$run")
  code="$(curl "${args[@]}" || true)"
  if [ "$code" != "$want" ]; then
    echo "smoke: $method $path answered ${code:-no response}, expected $want" >&2
    head -c 500 "$body" >&2; echo >&2
    exit 1
  fi
  echo "smoke: $method $path $code"
}

call 200 GET /health
call 201 POST /auth/register "" "{\"email\":\"organizer-$run@example.com\",\"password\":\"correct-horse-1\",\"name\":\"Mariela Ostrander\"}"
call 200 POST /auth/login "" "{\"email\":\"organizer-$run@example.com\",\"password\":\"correct-horse-1\"}"
org_token="$(jq -r .token "$body")"
call 201 POST /orgs "$org_token" "{\"name\":\"Harbourfront Nights\",\"slug\":\"harbourfront-$run\"}"
org_id="$(jq -r .org.id "$body")"
call 201 POST "/orgs/$org_id/events" "$org_token" '{"title":"Friday Show","description":"Doors at seven","timezone":"America/Toronto","starts_at_local":"2030-06-11T19:00","ends_at_local":"2030-06-11T22:00"}'
event_id="$(jq -r .event.id "$body")"
call 201 POST "/orgs/$org_id/events/$event_id/ticket-types" "$org_token" '{"name":"General","price_cents":2500,"quantity":100}'
tt_id="$(jq -r .ticket_type.id "$body")"
call 200 POST "/orgs/$org_id/events/$event_id/publish" "$org_token"
call 200 GET "/events/$event_id"

call 201 POST /auth/register "" "{\"email\":\"buyer-$run@example.com\",\"password\":\"correct-horse-2\",\"name\":\"Tobias Wren\"}"
buyer_token="$(jq -r .token "$body")"
call 201 POST "/events/$event_id/orders" "$buyer_token" "{\"items\":[{\"ticket_type_id\":\"$tt_id\",\"quantity\":2}]}"
order_id="$(jq -r .order.id "$body")"
call 200 POST "/orders/$order_id/pay" "$buyer_token" '{"card_number":"4242424242424242"}'
call 200 GET "/orders/$order_id" "$buyer_token"
status="$(jq -r .order.status "$body")"
tickets="$(jq -r '.tickets | length' "$body")"
if [ "$status" != paid ] || [ "$tickets" != 2 ]; then
  echo "smoke: order is $status with $tickets tickets, expected paid with 2" >&2
  exit 1
fi
echo "smoke: order paid with 2 tickets; the public contract answers"
