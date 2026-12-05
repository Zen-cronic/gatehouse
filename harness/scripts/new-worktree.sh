#!/usr/bin/env bash
# Create a builder's worktree with its own Docker stack settings.
#
#   harness/scripts/new-worktree.sh <name> <port>
#
# Makes ../gatehouse-worktrees/<name> on branch build/<name> from main, and writes a
# git-ignored .env there with the compose project name and the host port, so several
# stacks run side by side. Land the branch with harness/scripts/land.sh from inside it.

set -euo pipefail
name="${1:?usage: new-worktree.sh <name> <port>}"
port="${2:?usage: new-worktree.sh <name> <port>}"
primary="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
dir="$(dirname "$primary")/gatehouse-worktrees/$name"
[ ! -e "$dir" ] || { echo "new-worktree: $dir already exists" >&2; exit 1; }
git -C "$primary" worktree add -q -b "build/$name" "$dir" main
printf 'COMPOSE_PROJECT_NAME=gatehouse-%s\nGATEHOUSE_PORT=%s\n' "$name" "$port" > "$dir/.env"
git -C "$dir" check-ignore -q .env || echo "new-worktree: warning: .env is not git-ignored in this repo" >&2
echo "$dir (branch build/$name, port $port)"
