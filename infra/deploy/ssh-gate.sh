#!/usr/bin/env bash
# Forced command of the deploy key (security review H2, docs/deployment.md "Deploy key"):
#   restrict,command="/opt/reach/bin/ssh-gate.sh" ssh-ed25519 AAAA… github-deploy
# The key can only run the backend operations below, and only for commits on main: the server
# fetches the release files (compose.prod.yaml, config/) itself from the repository, so a leaked
# key cannot upload its own Compose file or run a shell. Installed root-owned together with
# backend.sh; `checksums` lets the workflow refuse to deploy when they differ from main.
set -euo pipefail
umask 077

root=${REACH_DEPLOY_ROOT:-/opt/reach}
bin=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
backend="$bin/backend.sh"
repo="$root/repo.git"

fail() {
  echo "ssh-gate: $*" >&2
  exit 1
}

# One line of letters, digits, spaces and dashes; at most three words.
command=${SSH_ORIGINAL_COMMAND:-}
[[ $command =~ ^[a-z0-9\ -]{1,120}$ ]] || fail "operation not allowed"
read -r -a args <<< "$command"
(( ${#args[@]} >= 1 && ${#args[@]} <= 3 )) || fail "operation not allowed"
op=${args[0]}
sha=${args[1]:-}
extra=${args[2]:-}

need_sha() {
  [[ $sha =~ ^[0-9a-f]{40}$ ]] || fail "expected a full commit SHA"
}

repo_url() {
  # REACH_REPO_URL from the server .env, read as data (never sourced).
  local url
  url=$(sed -n 's/^REACH_REPO_URL=//p' "$root/.env" | tail -n 1 | tr -d "\"'")
  [[ $url =~ ^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] ||
    fail "REACH_REPO_URL in $root/.env must be https://github.com/<owner>/<repo>"
  printf '%s\n' "$url"
}

stage() {
  local url
  url=$(repo_url)
  if [[ ! -d $repo ]]; then
    git init --quiet --bare "$repo"
  fi
  git -C "$repo" fetch --quiet --no-tags "$url" "+refs/heads/main:refs/remotes/origin/main"
  git -C "$repo" merge-base --is-ancestor "$sha" refs/remotes/origin/main ||
    fail "$sha is not on main"
  git -C "$repo" archive --output="$root/incoming-$sha.tar" "$sha" compose.prod.yaml config
  exec bash "$backend" stage "$sha"
}

case "$op" in
  previous)
    [[ -z $sha ]] || fail "previous takes no argument"
    exec bash "$backend" previous
    ;;
  checksums)
    [[ -z $sha ]] || fail "checksums takes no argument"
    cd "$bin" && exec sha256sum ssh-gate.sh backend.sh
    ;;
  stage)
    need_sha
    [[ -z $extra ]] || fail "stage takes one SHA"
    stage
    ;;
  pull)
    need_sha
    [[ -z $extra || $extra == always || $extra == missing ]] || fail "pull policy: always or missing"
    exec bash "$backend" pull "$sha" ${extra:+"$extra"}
    ;;
  activate | restore | stop-api | clear)
    need_sha
    [[ -z $extra ]] || fail "$op takes one SHA"
    exec bash "$backend" "$op" "$sha"
    ;;
  record)
    need_sha
    [[ $extra =~ ^[0-9a-f-]{36}$ ]] || fail "record needs a Worker version ID"
    exec bash "$backend" record "$sha" "$extra"
    ;;
  *)
    fail "operation not allowed"
    ;;
esac
