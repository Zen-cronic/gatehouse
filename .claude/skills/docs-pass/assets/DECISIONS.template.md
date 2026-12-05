# Decisions

Why the project is the way it is. Newest first. Never rewrite an entry; add a new one that supersedes it.

## YYYY-MM-DD: <short title>

- **Decision:** <what was decided>
- **Why:** <the reason, the constraint, who asked (as a role)>
- **Alternatives considered:** <option, and why not> (one line each)
- **Consequences:** <what this makes easier and harder>
- **Status:** accepted | proposed | superseded by <date and title>

## YYYY-MM-DD: Requirement change: <short title>

One entry per change request (skill `change-request`). A reader should be able to see what changed and how it was handled without opening another file.

- **Change:** <what changed, in one or two sentences>
- **Why:** <the reason and who asked, as a role>

| Req | Old wording | New wording | Kind | Tests | Code |
|---|---|---|---|---|---|
| R2 | <old text> | <new text> | changed | <test file: name> | <path> |
| R5 | | <new text> | added | <test file: name> | <path> |
| R4 | <old text> | | removed | <test removed or kept, and why> | |

- **Stored data:** <what existing rows become (defaults for a new column, a backfill), or "none">
- **Kept for compatibility:** <old behaviour still served, behind what, or "none">
- **Impact:** <tests, code, interfaces and docs touched>
- **Left out:** <parts not done in the time, with the reason, or "none">
- **Status:** accepted | proposed | superseded by <date and title>
