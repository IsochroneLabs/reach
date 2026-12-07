#!/usr/bin/env bash
# Driver for release.sh on GitHub Actions. Only the production job runs this script.
set -euo pipefail

scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ssh_config="$RUNNER_TEMP/reach-ssh/config"
wrangler="$RUNNER_TEMP/reach-wrangler/node_modules/.bin/wrangler"

backend() {
  # The deploy key's forced command (ssh-gate.sh on the server) reads the operation from the SSH
  # command line, validates it again and runs the server's own backend.sh (review H2).
  ssh -F "$ssh_config" reach-production "$*"
}

check_gate() {
  # The server's gate and backend scripts are installed by hand: refuse to deploy with others.
  local expected
  expected=$(cd "$scripts" && sha256sum ssh-gate.sh backend.sh)
  if [[ $(backend checksums) != "$expected" ]]; then
    echo "::error::ssh-gate.sh or backend.sh on the server differ from this workflow's copy." \
      "Reinstall them (docs/deployment.md, Deploy key)." >&2
    return 1
  fi
}

worker() {
  "$wrangler" --cwd "$RELEASE_TREE/web" "$@"
}

worker_version() {
  curl -sS --max-time 20 -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/reach/deployments" |
    jq -er '
      if .success then
        if .result.deployments == [] then "-" else
          .result.deployments[0].versions |
          if length == 1 and .[0].percentage == 100 then .[0].version_id
          else error("Expected a single active Worker version") end
        end
      elif (.errors | length == 1 and .[0].code == 10007) then "-"
      else error("Cloudflare could not list Worker deployments") end'
}

frontend_sha() {
  curl -fsS --max-time 10 -H 'Cache-Control: no-cache' "$WEB_URL/?deploy=${1:-preflight}" |
    sed -nE 's/.*<meta name="build-sha" content="([0-9a-f]{40})"[^>]*>.*/\1/p'
}

api_healthy() {
  local sha=$1 headers="$RUNNER_TEMP/reach-api-headers"
  curl -fsS --max-time 10 -D "$headers" -H "Origin: $WEB_URL" "$API_BASE/health?deploy=$sha" |
    jq -e --arg sha "$sha" '.status == "ok" and .build_sha == $sha' >/dev/null &&
    tr -d '\r' < "$headers" | grep -ixF "access-control-allow-origin: $WEB_URL" >/dev/null
}

verify() {
  local web_sha=$1 api_sha=$2 served attempt
  for attempt in {1..12}; do
    if [[ $web_sha == - ]] || { served=$(frontend_sha "$web_sha") && [[ $served == "$web_sha" ]]; }; then
      if [[ $api_sha == - ]] || api_healthy "$api_sha"; then
        return
      fi
    fi
    sleep 5
  done
  echo "Expected frontend $web_sha and API $api_sha." >&2
  return 1
}

case "$1" in
  setup-ssh)
    : "${DEPLOY_SSH_KEY:?}" "${DEPLOY_KNOWN_HOSTS:?}" "${TUNNEL_SERVICE_TOKEN_ID:?}" "${TUNNEL_SERVICE_TOKEN_SECRET:?}"
    [[ $DEPLOY_HOST =~ ^[a-z0-9.-]+$ && $DEPLOY_USER =~ ^[a-z][a-z0-9_-]*$ ]]
    [[ $WEB_URL =~ ^https://[a-z0-9.-]+$ && $API_BASE =~ ^https://[a-z0-9.-]+/api$ ]]
    umask 077
    mkdir -p "$RUNNER_TEMP/reach-ssh"
    printf '%s\n' "$DEPLOY_SSH_KEY" > "$RUNNER_TEMP/reach-ssh/key"
    printf '%s\n' "$DEPLOY_KNOWN_HOSTS" > "$RUNNER_TEMP/reach-ssh/known_hosts"
    ssh-keygen -F "$DEPLOY_HOST" -f "$RUNNER_TEMP/reach-ssh/known_hosts" >/dev/null
    cat > "$ssh_config" <<EOF
Host reach-production
  HostName $DEPLOY_HOST
  User $DEPLOY_USER
  IdentityFile $RUNNER_TEMP/reach-ssh/key
  UserKnownHostsFile $RUNNER_TEMP/reach-ssh/known_hosts
  GlobalKnownHostsFile /dev/null
  StrictHostKeyChecking yes
  HostKeyAlgorithms ssh-ed25519
  IdentitiesOnly yes
  BatchMode yes
  ConnectTimeout 20
  ServerAliveInterval 15
  ServerAliveCountMax 3
  ProxyCommand $RUNNER_TEMP/reach-cloudflared access ssh --hostname %h
EOF
    ;;
  baseline)
    state=$(backend previous)
    if [[ -n $state ]]; then
      read -r sha version <<< "$state"
      printf '%s %s %s\n' "$sha" "$sha" "$version"
    else
      # On the first paired deploy, the Worker may have no active version or custom domain.
      version=$(worker_version)
      sha=-
      if [[ $version != - ]]; then
        sha=$(frontend_sha 2>/dev/null || true)
        sha=${sha:--}
      fi
      printf -- '- %s %s\n' "$sha" "$version"
    fi
    ;;
  prepare)
    sha=$2
    previous=$3
    check_gate
    # The server fetches compose.prod.yaml and config/ of $sha itself and refuses SHAs not on main.
    backend stage "$sha"
    backend pull "$sha"
    if [[ $previous != - && $previous != "$sha" ]]; then
      backend pull "$previous" missing
    fi
    ;;
  deploy-frontend)
    worker deploy --domain "${WEB_URL#https://}" --message "deploy-$2"
    ;;
  deploy-backend)
    backend activate "$2"
    ;;
  verify)
    # Served build SHA, API health and CORS. The browser smoke test runs in the next job, which
    # has no secrets, because it executes the project's npm packages (review M5).
    verify "$2" "$3"
    ;;
  record)
    version=${3:-}
    if [[ -z $version ]]; then
      version=$(worker_version)
    fi
    [[ $version =~ ^[0-9a-f-]{36}$ ]]
    backend record "$2" "$version"
    ;;
  restore-backend)
    if [[ $2 == - ]]; then
      backend stop-api "$3"
    else
      backend restore "$2"
    fi
    ;;
  restore-frontend)
    if [[ $2 != - && $(worker_version) != "$2" ]]; then
      worker rollback "$2" --message "restore-verified-$2"
      test "$(worker_version)" = "$2"
    fi
    ;;
  clear)
    backend clear "$2"
    ;;
  *)
    echo "Unknown production operation: $1" >&2
    exit 1
    ;;
esac
