#!/usr/bin/env bash
# Prove the project starts from a fresh clone with Docker Compose, then tear it down.
#
#   scripts/compose-check.sh [--repo PATH_OR_URL] [--ref REF] [--file compose.yaml]
#                            [--health URL] [--timeout SECONDS] [--no-env | --env] [--keep]
#
# Steps: clone into a temp dir (only committed files, like a new contributor), copy
# .env.example to .env if present, `docker compose up -d --build --wait`, curl the health
# URL until it answers 2xx, print service states, then `docker compose down -v` and delete
# the clone. Exit 0 when healthy, 1 on failure, 2 on usage errors.
#
# --no-env starts the stack the way a grader does: no .env is created, Docker runs with a
# clean environment (only DOCKER_*, BUILDKIT_*, PATH, HOME, USER and TMPDIR pass through),
# and any "variable is not set" warning from `docker compose config` fails the check.
# --env (the default) copies .env.example to .env first.
#
# Defaults come from ~/.config/agent-harness/<project>.json, else the clone's committed
# .agent-harness.json: commands.compose_file, commands.health_url, and commands.compose_env
# ("none" for --no-env, "example" for --env).

set -euo pipefail

repo=""; ref=""; file=""; health=""; timeout=300; keep=0; envmode=""
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) shift; repo="${1:?}" ;;
    --ref) shift; ref="${1:?}" ;;
    --file) shift; file="${1:?}" ;;
    --health) shift; health="${1:?}" ;;
    --timeout) shift; timeout="${1:?}" ;;
    --keep) keep=1 ;;
    --no-env) envmode=none ;;
    --env) envmode=example ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "compose-check: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done

command -v docker >/dev/null || { echo "compose-check: docker is not installed" >&2; exit 2; }
docker compose version >/dev/null 2>&1 || { echo "compose-check: docker compose v2 is required" >&2; exit 2; }
docker info >/dev/null 2>&1 || { echo "compose-check: the Docker daemon is not running" >&2; exit 2; }

if [ -z "$repo" ]; then
  repo="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "compose-check: pass --repo or run inside a git repo" >&2; exit 2; }
fi
[ -z "$ref" ] && [ -d "$repo/.git" ] && ref="$(git -C "$repo" rev-parse HEAD)"

# The private settings file for this repo, when there is one (the clone's .agent-harness.json is read later)
common="$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
name="$(basename "${common%/.git}")"
settings="${AGENT_HARNESS_CONFIG_DIR:-$HOME/.config/agent-harness}/$name.json"
read_setting() {
  [ -f "$1" ] && command -v python3 >/dev/null || return 0
  python3 -I -c 'import json,sys; c=json.load(open(sys.argv[1])).get("commands",{}); print(c.get(sys.argv[2]) or "")' "$1" "$2" 2>/dev/null || true
}
fill_defaults() {
  [ -z "$file" ] && file="$(read_setting "$1" compose_file)"
  [ -z "$health" ] && health="$(read_setting "$1" health_url)"
  [ -z "$envmode" ] && envmode="$(read_setting "$1" compose_env)"
  return 0
}
fill_defaults "$settings"

# The docker command. In no-env mode it runs with a clean environment, like a grader's shell.
dc() {
  if [ "$envmode" = none ]; then
    local pass=(PATH="$PATH" HOME="$HOME") v
    [ -n "${USER:-}" ] && pass+=(USER="$USER")
    [ -n "${TMPDIR:-}" ] && pass+=(TMPDIR="$TMPDIR")
    while IFS= read -r v; do
      case "$v" in DOCKER_*|BUILDKIT_*) pass+=("$v=${!v}") ;; esac
    done < <(compgen -e)
    env -i "${pass[@]}" docker compose "$@"
  else
    docker compose "$@"
  fi
}

work="$(mktemp -d "${TMPDIR:-/tmp}/compose-check.XXXXXX")"
project="cc$(date +%s)"
cleanup() {
  local code=$?
  if [ -d "$work/src" ] && [ "$keep" = 0 ]; then
    (cd "$work/src" && dc -p "$project" ${file:+-f "$file"} down -v --remove-orphans >/dev/null 2>&1) || true
    rm -rf "$work"
  elif [ "$keep" = 1 ]; then
    echo "compose-check: --keep set; stack $project and clone $work left running"
  fi
  exit "$code"
}
trap cleanup EXIT INT TERM

echo "compose-check: cloning into a fresh temp dir"
git clone --quiet --no-local "$repo" "$work/src"
cd "$work/src"
[ -n "$ref" ] && git checkout --quiet "$ref"
echo "compose-check: at $(git rev-parse --short HEAD)"

fill_defaults .agent-harness.json
case "${envmode:-example}" in
  none) envmode=none ;;
  example) envmode=example ;;
  *) echo "compose-check: commands.compose_env must be \"none\" or \"example\", not \"$envmode\"" >&2; exit 2 ;;
esac

if [ -z "$file" ]; then
  for f in compose.yaml compose.yml docker-compose.yaml docker-compose.yml; do [ -f "$f" ] && file="$f" && break; done
fi
if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "compose-check: no compose file in the clone (is it committed?)"
  exit 1
fi

if [ "$envmode" = none ]; then
  echo "compose-check: no-env mode: no .env is created and Docker gets a clean environment, as a grader runs it"
  [ -f .env ] && echo "compose-check: warning: a .env file is committed; compose reads it, and it may hold values that should not be in git"
elif [ -f .env.example ] && [ ! -f .env ]; then
  cp .env.example .env
  echo "compose-check: copied .env.example to .env (placeholders only)"
fi

echo "compose-check: docker compose -f $file config"
if ! config_out="$(dc -p "$project" -f "$file" config --quiet 2>&1)"; then
  printf '%s\n' "$config_out"
  echo "compose-check: docker compose config failed"
  exit 1
fi
[ -n "$config_out" ] && printf '%s\n' "$config_out"
if [ "$envmode" = none ] && unset_vars="$(printf '%s\n' "$config_out" | grep -i 'variable is not set')"; then
  echo "compose-check: the compose file uses variables that are not set without a .env:"
  printf '%s\n' "$unset_vars"
  echo "compose-check: give each one a default in the compose file (\${NAME:-value}) so a plain \`docker compose up\` works"
  exit 1
fi

echo "compose-check: up --build --wait (timeout ${timeout}s)"
if ! dc -p "$project" -f "$file" up -d --build --wait --wait-timeout "$timeout"; then
  echo "compose-check: services did not become healthy. Last logs:"
  dc -p "$project" -f "$file" ps -a
  dc -p "$project" -f "$file" logs --tail 60 || true
  exit 1
fi
dc -p "$project" -f "$file" ps

if [ -n "$health" ]; then
  echo "compose-check: waiting for $health"
  deadline=$(( $(date +%s) + timeout ))
  until code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$health" || true)"; [ "${code:0:1}" = 2 ]; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "compose-check: $health did not return 2xx (last: ${code:-none})"
      dc -p "$project" -f "$file" logs --tail 60 || true
      exit 1
    fi
    sleep 2
  done
  echo "compose-check: $health returned $code"
else
  echo "compose-check: no health URL given (--health or commands.health_url); relied on healthchecks only"
fi

echo "compose-check: healthy from a fresh clone"
