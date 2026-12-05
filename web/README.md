# Gatehouse attendee site

A small website for people who want to go to an event: find one, hold tickets, pay with the test card, and see the tickets afterwards. It talks to the Gatehouse API and adds nothing to it.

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

- `server.mjs` serves the files in `public/` from a fixed list and answers a small set of routes under `/local/`. Each one calls one named API route. It never forwards an arbitrary path.
- A visitor gets a guest account the first time they need one. Its token stays in an HttpOnly, SameSite=Strict cookie scoped to `/local/` and never reaches page scripts or a URL.
- Every response carries a Content-Security-Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. A POST must come from the site's own origin.
- Paying sends the API's test card that always succeeds. No real payment happens.
- `bridge.mjs` and `public/booking.js` hold the booking rules that the tests cover.

## Tests

```sh
node --test web/scripts/*.test.mjs
```

## Fonts and images

| File | What it is | Source and licence |
|---|---|---|
| `public/fonts/archivo.woff2` | Archivo, the heading face | Copyright 2020 The Archivo Project Authors, https://github.com/Omnibus-Type/Archivo. SIL Open Font License 1.1, full text in `public/fonts/archivo-OFL.txt`. |
| `public/fonts/atkinson.ttf` | Atkinson Hyperlegible Next, the text face | Copyright 2020-2024 The Atkinson Hyperlegible Next Project Authors, https://github.com/googlefonts/atkinson-hyperlegible-next. SIL Open Font License 1.1, full text in `public/fonts/atkinson-OFL.txt`. |
| `public/posters/record.webp`, `press.webp`, `film.webp`, `paper.webp` | Cover images for the four listings | Made for this project with an image generator. They are not photographs and are not taken from any other source. |

The drawn covers in `public/art.js` are code in this folder.
