# The requests of docs/WALKTHROUGH.md, run with fresh users and a fresh slug.
#   BASE_URL=http://localhost:8080 bash conformance/walkthrough.sh
set -u
U=$(date +%s)$RANDOM
API=${BASE_URL:-http://localhost:8080}/api
curl -s $API/health; echo
curl -s -w ' [%{http_code}]\n' -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d "{\"email\":\"organizer-$U@example.com\",\"password\":\"correct-horse-1\",\"name\":\"Organizer\"}" | sed -E 's/"token":"[^"]*"/"token":"<hidden>"/'
ORG_TOKEN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d "{\"email\":\"organizer-$U@example.com\",\"password\":\"correct-horse-1\"}" | jq -r .token)
echo "1 login token len: ${#ORG_TOKEN}"
ORG_ID=$(curl -s -X POST $API/orgs -H "Authorization: Bearer $ORG_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"Night Shows\",\"slug\":\"night-shows-$U\"}" | jq -r .org.id)
echo "2 org: $ORG_ID"
EVENT_ID=$(curl -s -X POST $API/orgs/$ORG_ID/events -H "Authorization: Bearer $ORG_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Friday Show","description":"Doors at seven","timezone":"America/Toronto",
       "starts_at_local":"2027-06-11T19:00","ends_at_local":"2027-06-11T22:00"}' | jq -r .event.id)
echo "3 event: $EVENT_ID"
TT_ID=$(curl -s -X POST $API/orgs/$ORG_ID/events/$EVENT_ID/ticket-types \
  -H "Authorization: Bearer $ORG_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"General","price_cents":2500,"quantity":100}' | jq -r .ticket_type.id)
echo "3 tt: $TT_ID"
curl -s -w ' [%{http_code}]\n' -X POST $API/orgs/$ORG_ID/events/$EVENT_ID/publish -H "Authorization: Bearer $ORG_TOKEN"
curl -s -w ' [%{http_code}]\n' $API/events/$EVENT_ID
BUYER_TOKEN=$(curl -s -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d "{\"email\":\"buyer-$U@example.com\",\"password\":\"correct-horse-2\",\"name\":\"Buyer\"}" | jq -r .token)
ORDER_ID=$(curl -s -X POST $API/events/$EVENT_ID/orders -H "Authorization: Bearer $BUYER_TOKEN" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: walkthrough-order-1' \
  -d "{\"items\":[{\"ticket_type_id\":\"$TT_ID\",\"quantity\":2}]}" | jq -r .order.id)
echo "4 order: $ORDER_ID"
curl -s -w ' [%{http_code}]\n' -X POST $API/orders/$ORDER_ID/pay -H "Authorization: Bearer $BUYER_TOKEN" \
  -H 'Content-Type: application/json' -d '{"card_number":"4242424242424242"}' | sed -E 's/"code":"[^"]*"/"code":"<hidden>"/g'
curl -s -w ' [%{http_code}]\n' $API/me/tickets -H "Authorization: Bearer $BUYER_TOKEN" | sed -E 's/"code":"[^"]*"/"code":"<hidden>"/g'
curl -s -w ' [%{http_code}]\n' $API/orgs/$ORG_ID/ledger -H "Authorization: Bearer $ORG_TOKEN"
