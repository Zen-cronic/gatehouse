# Timeline

How the build was steered: the current status, then one line per steering moment. Times are EST on 2026-12-05.

## Status

- **Phase:** foundation (skeleton, request pipeline, schema), with four test writers working from the spec in parallel.
- **Landed on main:** harness, spec, rules (`HARNESS.md`) and seeded decisions (`DECISIONS.md`).
- **Open findings:** none yet.
- **Next:** foundation checkpoint, then auth, orgs and members; module builders start in worktrees.

## Log

| Time | Who | What happened |
|---|---|---|
| 10:45 | Organizer | Spec released. |
| 10:48 | Lead session | Empty repo created, harness vendored with `install.sh vendor <repo> event`, spec copied verbatim to `SPEC.md`, first commit pushed. |
| 10:50 | Operator | Decided to hand in a steering summary in place of raw chat logs (logs are optional), and to keep README and DECISIONS as plain technical docs. |
| 10:52 | Operator | Approved two edits to `.agent-harness.json` (agents may not edit it on their own): health URL to `/api/health`, compose file to `docker-compose.yml`, both from the spec's runtime contract. |
| 10:53 | Operator | Stopped the first two agents a minute after they started, before they wrote anything: plan first, then build. |
| 11:25 | Operator | Approved the build plan: one lead, a foundation builder, module builders in separate worktrees with their own Docker stacks, test writers on a different model from the builder of the same module, reviews by a second model family, and a landing script in place of the hooks. |
| 11:27 | Operator | Chose Node 24 and PostgreSQL 17 over the plan's Node 22 and PostgreSQL 16. |
| 11:30 | Lead session | Wrote `HARNESS.md` (rules, agents, commands) and seeded `DECISIONS.md` with 42 calls and the object shapes before any code, so tests and code share one reading of the spec. |
| 11:32 | Lead session | Started the foundation builder and four test writers. |
