# Decisions: webhooks

Judgment calls made while building the webhook routes and the delivery worker. `SPEC.md` and section A of `DECISIONS.md` (D39 to D42) win wherever they speak; these fill what they leave open.

## Registration

| Id | Open point | Our call | Why |
|---|---|---|---|
| W1 | URL spelling | At most 2,048 characters. The raw text must start with `http://` or `https://` (any case) followed by a host. Spaces, control characters and invisible Unicode spaces anywhere are a 400. Any `@` before the first `/`, `\`, `?` or `#` is a 400, as is a user name or password the parser finds. The URL is stored exactly as sent. | The WHATWG parser quietly drops tabs and new lines and reads `https:///hook` or `https:\\host` as a host; refusing those spellings means the URL checked is the URL the user meant |
| W2 | Names that mean this machine | `localhost`, `*.localhost`, the `ip6-*` names Docker writes into the hosts file, `localhost.localdomain`, `metadata`, `instance-data` and any `*.internal` name are a 400 whatever DNS says, with or without a trailing dot. | D40; the resolver may not know them, and the cloud metadata names should never be reachable |
| W3 | IPv6 ranges | Only global unicast (`2000::/3`) is allowed, minus Teredo, documentation, ORCHID and benchmarking ranges. IPv4-mapped, IPv4-translated, IPv4-compatible, NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`) addresses are judged by the IPv4 address they carry; local-use NAT64 is blocked. A zone id is blocked. | An allow list of one range cannot miss a local range; the embedded forms reach the IPv4 address they carry |
| W4 | IPv4 ranges | Blocked: `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4` (broadcast included). | D40's list, plus the documentation and benchmarking ranges that no receiver uses |
| W5 | DNS at registration | Every address the name resolves to is checked; one blocked address rejects the URL. A name that does not resolve, or whose lookup takes more than 3 seconds, is accepted (D40). | Registration must not depend on DNS being reachable |
| W6 | `WEBHOOK_ALLOWED_HOSTS` | Compared with the parsed host name exactly, ignoring case; a trailing dot does not match. A listed host skips the name and address checks only; scheme, credentials and shape rules still apply. | The spec's "matched exactly" |
| W7 | Secret | `whsec_` followed by 64 hex digits (32 random bytes). The HMAC key is that whole string, as shown. | D39, D41 |
| W8 | Secret at rest | Stored encrypted with AES-256-GCM under `deriveKey('webhook-secret-encryption')`, with the webhook id as associated data. It is decrypted only by the worker, just before signing. | It must be usable for signing, so it cannot be hashed; a database dump alone does not yield it |
| W9 | Event types | A list of 1 to 50 entries, each one of the five types, exact spelling; duplicates collapse in first-seen order. | D39 |

## Delivery

| Id | Open point | Our call | Why |
|---|---|---|---|
| W10 | Which address is used | The host is resolved once per attempt; every answer is checked; the request goes to the first answer, by IP. The Host header carries the original host and port, and for https the original host name is the TLS server name and the name the certificate is checked against. No connection pooling. | D40: "delivery connects to the address it checked" |
| W11 | The 5 second limit | Covers the whole attempt: the DNS lookup, connecting, sending and the response headers. The response is judged on its status line; at most 64 KB of the body is read, then the connection is closed. | "No response within 5 seconds is a failure" |
| W12 | When the next attempt is due | `WEBHOOK_RETRY_BASE_SECONDS x 2^(n-1)` after attempt n has finished (so a 5 second timeout adds to the wait). Five attempts, then the delivery is `failed`. | "Waiting ... after each failed attempt" |
| W13 | What an attempt records | `status_code` is the HTTP status for any response, 3xx included; null for a timeout, a refused or dropped connection, an unresolved host or a blocked address. `created_at` is when the attempt started. An internal reason (`blocked`, `unresolved`, `timeout`, `network`, `response`) is stored but never returned. | D42 |
| W14 | Request headers | `Content-Type: application/json`, `User-Agent: Gatehouse-Webhooks/1.0`, `X-Gatehouse-Timestamp`, `X-Gatehouse-Signature`. The body is `{id, type, created_at, data}` in that order; `created_at` is the event's. | The spec's envelope |
| W15 | Worker | One loop per process, woken by `LISTEN` on the outbox channel, by a timer set for the earliest retry, and by a 1 second poll. It claims due rows in one statement (`FOR UPDATE SKIP LOCKED`, then `locked_until = now() + 20 s`), sends outside any transaction, and records the attempt and the new state in one transaction guarded by the attempt count. At most 32 attempts in flight per process and 4 per webhook. | E5, E9; a slow receiver cannot hold every slot |
| W16 | A restart | Anything due is picked up on start. An attempt cut off by the restart was never recorded, so it is sent again with the same attempt number once its 20 second claim has lapsed. | At-least-once is the only guarantee an HTTP sender can give; the attempt is still recorded once |
| W17 | An event and a webhook of different orgs | Never sent; the delivery is marked failed with a null status. The outbox already only fans out to the org's own webhooks; this is a second guard. | Tenancy |
