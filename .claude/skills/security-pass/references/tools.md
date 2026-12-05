# Security tools: install and run

Checked 2026-11-29. Prefer a project's pinned versions or CI images when they exist.

| Tool | Install | Run | Docs |
|---|---|---|---|
| gitleaks | `brew install gitleaks`, or a release binary | `gitleaks git --redact -v .` (history), `gitleaks dir --redact -v <path>` (files). `detect` and `protect` are deprecated since v8.19.0 | https://github.com/gitleaks/gitleaks |
| semgrep | `brew install semgrep`, or `pipx install semgrep` | `semgrep scan --config auto` (fetches Registry rules and sends the project URL), or `--config p/default --metrics off`. `semgrep ci` needs `semgrep login` | https://semgrep.dev/docs/cli-reference |
| npm audit | ships with npm | `npm audit --audit-level=high`, `npm audit --omit=dev` for production only | https://docs.npmjs.com/cli/commands/npm-audit |
| pip-audit | `pipx install pip-audit`, or as a Poetry dev dependency | `pip-audit` (active environment), `pip-audit -r requirements.txt`, `pip-audit .` (pyproject) | https://github.com/pypa/pip-audit |
| trivy | `brew install trivy` | `trivy image <image>`, `trivy fs --scanners vuln,secret,misconfig <dir>` | https://github.com/aquasecurity/trivy |

## Without installing: the official Docker images

When a scanner is not on the machine (or installing it would cost time), run its image. Pull them ahead of a timed build: `docker pull zricethezav/gitleaks:latest aquasec/trivy:latest`. Run from the repo root.

```sh
# Secrets in the history, and in the files as they are now
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest git --redact --no-banner /repo
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest dir --redact --no-banner /repo

# Vulnerable dependencies, secrets and misconfiguration in the files
docker run --rm -v "$PWD:/repo" aquasec/trivy:latest fs --scanners vuln,secret,misconfig --severity HIGH,CRITICAL /repo

# The image you ship (build it first); the socket lets trivy read the local image
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:latest image --severity HIGH,CRITICAL --ignore-unfixed <image>

# Every image the compose file names, the database and cache images included (graders may scan them all)
docker compose config --images | while read -r image; do
  echo "== $image"
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:latest image --severity HIGH,CRITICAL --ignore-unfixed --quiet "$image"
done
```

Record the image tag or digest you ran next to each result, since `latest` moves.

## Python environments

Install Python tools with `pipx`, or into the project's environment as a dev dependency (for Poetry: `poetry add --group dev pip-audit`). Do not `pip install` into the system Python.

## In CI

- gitleaks: run on every push with `fetch-depth: 0` so history is scanned.
- Dependency audits: fail on high and critical. Allow a documented ignore list with a reason and an expiry date.
- trivy: scan the image you ship, after the build step.
