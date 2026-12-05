# Security

What was checked, with what, and what was found. Dated, so a reader knows how current it is. Run with skill `security-pass`.

Last checked: YYYY-MM-DD, at commit <short hash>.

## Tools run

| Tool | Version or image | Command | Result |
|---|---|---|---|
| gitleaks | <version or image digest> | `gitleaks git --redact` | <0 findings> |
| trivy (files) | <version> | `trivy fs --scanners vuln,secret,misconfig --severity HIGH,CRITICAL .` | <counts> |
| trivy (image) | <version> | `trivy image --severity HIGH,CRITICAL --ignore-unfixed <image>` | <counts> |
| <dependency audit> | <version> | `npm audit --audit-level=high` | <counts> |

## What tools cannot check, and the test that does

| Concern | How it is handled | Test |
|---|---|---|
| Users reach only their own data | <ownership check on every route that takes an id> | <test file: name> |
| Passwords | <hashing algorithm and cost> | <test file: name> |
| Rate limits | <which key, which limit, the response> | <test file: name> |
| Input validation | <where and how> | <test file: name> |
| Secrets | <read from the environment only; none in the image or the repo> | <scan above> |

## Findings

| Finding | Severity | Where | Status |
|---|---|---|---|
| <what> | <HIGH> | <path:line or package> | fixed in <commit> / accepted because <reason> |
