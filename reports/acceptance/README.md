# Acceptance runs

An acceptance judge reads only the spec and tests only the running API. It never sees the code, the tests or the conversation that produced them. These are the three runs on 2026-12-05 (times are EST).

| Run | When | Run by | Result | Scripts | Report |
|---|---|---|---|---|---|
| Base spec | 13:15 | Claude Fable 5.2 | 737 of 739 checks pass. 2 failures and 15 open readings; the rulings are in the `HARNESS.md` review log (13:15 row). | `acceptance/base/` | the `HARNESS.md` review log and `TIMELINE.md` (13:16) |
| Addendum A (teams) | about 14:00 | Claude Fable 5.2 | 459 of 459 checks pass | `acceptance/addendum-a/` | the `HARNESS.md` review log and `TIMELINE.md` (14:16) |
| Addendum B (promo codes, fees and tax, reserved seats, transfers) | 16:00, `main` at `df5446f` | Claude Opus 5.5 | 228 checks, 226 pass. The 2 failures were mistakes in the acceptance judge's own scripts. No real failure, no open reading. | `acceptance/addendum-b/` | [addendum-b-1600-df5446f.md](addendum-b-1600-df5446f.md) |

`TIMELINE.md` gives 237 checks for Addendum B at 15:55. That count, and a later 275, were added up by hand in the acceptance judge's chat reports. The report above counts from the run outputs.

## Running the scripts

Every script reads the API address from `BASE_URL` (default `http://localhost:8080`). Each one creates its own users and orgs with made-up names and `example.com` addresses, and holds no credentials. Saved state and outputs (`*.json`, `*.log`, `*.out`) are ignored by `acceptance/.gitignore`, because they can hold tokens.

- **Base:** `node acceptance/base/01-auth.mjs`, and so on. A few scripts depend on another:
  - Run `04-expiry-setup.mjs`, wait `ORDER_HOLD_SECONDS`, then run `04-expiry-verify.mjs`.
  - Run `09-misc.mjs`, then `11-more.mjs` after the 60 s rate-limit window.
  - Scripts whose header says "probe" print results and make no pass or fail.
- **Addendum A:** run `node acceptance/addendum-a/setup.mjs` first. It saves the fixture to a file named state.json next to it (ignored by git), and `c1.mjs` to `c7.mjs` read it.
- **Addendum B:** `python3 acceptance/addendum-b/fees.py`, and so on. `expiry.py` waits for the order hold (600 s by default).
