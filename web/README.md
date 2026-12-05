# Gatehouse site

A small website on top of the Gatehouse API, in two parts.

- **For people going to an event:** find one, hold tickets, pay with the test card, and see the tickets afterwards. No account is needed.
- **For hosts:** sign up or sign in, create an organization, and manage its events, attendees and check-in, orders and refunds, people, teams, ledger and webhooks. "Try as owner" and "Try as staff" on the Host page set up a sample organization so the screens can be seen without typing anything.

It talks to the API and adds nothing to it.

It is separate from the API. `docker compose up` does not start it, and the API's tests do not cover it.

## Start it

Node 24, no install step.

```sh
node web/server.mjs
```

Then open http://127.0.0.1:4317 in a browser. Use that exact address: the server answers only requests whose Host header is `127.0.0.1` and its own port, so `localhost` is refused.

Two layouts show the same events. `?look=poster` is the default and `?look=calendar` is the other. The switch on the Discover page changes between them.

## Settings

Both are environment variables.

| Name | Default | What it does |
|---|---|---|
| `GATEHOUSE_API` | `http://127.0.0.1:8080/api` | Address of the Gatehouse API. Must be a plain http or https address. |
| `PORT` | `4317` | Port the site listens on. It always binds to 127.0.0.1. |

Example against an API on another port:

```sh
GATEHOUSE_API=http://127.0.0.1:8188/api PORT=4317 node web/server.mjs
```

## Listings

`scripts/seed.mjs` publishes the four Toronto listings in `public/catalog.js`, each with one ticket type. It skips any listing whose title is already published, so it is safe to run again. It registers its own organiser account with a random password that is never stored or printed.

```sh
GATEHOUSE_API=http://127.0.0.1:8188/api node web/scripts/seed.mjs
```

Venue, neighbourhood, category and cover artwork are not API data. They live in `public/catalog.js` and are matched to events by title. An event that is not in that file still shows, with a drawn cover and no venue.

## How it is put together

- `server.mjs` serves the files in `public/` and answers routes under `/local/`. The attendee pages use a few fixed routes. The host pages use `/local/api/`, which passes a request on only when its method and path match the list of API routes in `local-api.mjs`. Anything else is a 404.
- API tokens stay on the server. `server-session.mjs` keeps them in a small SQLite file, `web/.private/sessions.sqlite`, which `web/.gitignore` keeps out of the repository. The browser only holds a random handle in an HttpOnly, SameSite=Strict cookie scoped to `/local/`. Sign-in and sign-up answers have the token removed before they reach the page.
- A visitor who books without an account gets a guest account the first time they need one.
- Every response carries a Content-Security-Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. Any request that is not a GET must come from the site's own origin.
- Paying sends the API's test card that always succeeds. No real payment happens.
- `demo-workspace.mjs` builds the sample organization behind "Try as owner" and "Try as staff": two accounts with random passwords, one organization, one published event and one paid order.
- `bridge.mjs` and `public/booking.js` hold the booking rules that the tests cover.

### Webhooks from the host screens

The Webhooks screen registers one fixed address, `http://host.docker.internal:<PORT>/local/demo-webhook`, which is this site's own receiver. It reads each delivery and answers 204. The API refuses private addresses unless the host is allowed, so start the API with `WEBHOOK_ALLOWED_HOSTS=host.docker.internal` for that screen to work. Without it, registering answers 400 `validation_error`. The signing secret is not passed to the page.

## Tests

```sh
npm test --prefix web
```

The server tests in `test/` name the port and API address they were written against, so the `test` script sets `PORT` and `GATEHOUSE_API` to those values. No server is started and nothing is contacted. The booking tests alone run with `node --test web/scripts/*.test.mjs`.

## Fonts and images

| File | What it is | Source and licence |
|---|---|---|
| `public/fonts/archivo.woff2` | Archivo, the heading face | Copyright 2020 The Archivo Project Authors, https://github.com/Omnibus-Type/Archivo. SIL Open Font License 1.1, full text in `public/fonts/archivo-OFL.txt`. |
| `public/fonts/atkinson.ttf` | Atkinson Hyperlegible Next, the text face | Copyright 2020-2024 The Atkinson Hyperlegible Next Project Authors, https://github.com/googlefonts/atkinson-hyperlegible-next. SIL Open Font License 1.1, full text in `public/fonts/atkinson-OFL.txt`. |
| `public/posters/record.webp`, `press.webp`, `film.webp`, `paper.webp`, `door.webp` | Cover images for the four listings, and the ticket punch shown on the host screens | Made for this project with an image generator. They are not photographs and are not taken from any other source. |

The drawn covers in `public/art.js` are code in this folder.
