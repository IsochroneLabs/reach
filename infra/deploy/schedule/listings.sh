#!/usr/bin/env bash
# Daily WG-Gesucht listings job on the server (arch. O24, extension plan F4.9, notes N20/N39).
# Started by reach-listings.service (reach-listings.timer, 04:00 Europe/Berlin) as reach-deploy.
# Same steps as `make listings` (crawl, then publish for exit 0 or 3), run in the pipeline image
# of the verified release. Shares /opt/reach/refresh.lock with the refresh: while a refresh runs,
# the listings job is skipped and tried again the next night.
# Installed by hand at /opt/reach/bin/listings.sh (docs/deployment.md, Scheduled jobs).
set -euo pipefail

test "$(id -un)" = reach-deploy
root=/opt/reach
cd "$root"
export REACH_DATA_DIR="$root/data"
read -r REACH_RELEASE_SHA _ < "$root/verified-release"
[[ $REACH_RELEASE_SHA =~ ^[0-9a-f]{40}$ ]]
export REACH_RELEASE_SHA
release="$root/releases/$REACH_RELEASE_SHA"
compose=(docker compose --project-name reach --env-file "$root/.env"
  -f "$release/compose.prod.yaml" --profile pipeline)

exec 9>"$root/refresh.lock"
if ! flock -n 9; then
  echo "$(date -Iseconds) refresh lock held; listings skipped"
  exit 0
fi

run() {
  # Matches the refresh runbook: host UID for files in data/, no dependencies started.
  "${compose[@]}" run --rm --no-deps -T --interactive=false \
    --user "$(id -u):$(id -g)" --entrypoint python pipeline -m "$@"
}

echo "$(date -Iseconds) listings crawl, release $REACH_RELEASE_SHA"
rc=0
run reach_pipeline.listings.crawl --config config/config.yaml || rc=$?
# 3 = blocked by the site: the partial snapshot is published and the job still fails (N39).
if [[ $rc -eq 0 || $rc -eq 3 ]]; then
  run reach_pipeline.listings.publish --config config/config.yaml --sql-dir infra/db || rc=$?
fi

if [[ $rc -ne 0 ]]; then
  # notify never raises; FAILURE_WEBHOOK_URL comes from the server .env via the pipeline service.
  "${compose[@]}" run --rm --no-deps -T --interactive=false --entrypoint python pipeline \
    -c 'import sys; from reach_pipeline import notify; notify.failure(sys.argv[1])' \
    "reach daily listings job failed (exit $rc, release $REACH_RELEASE_SHA)" || true
fi
echo "$(date -Iseconds) listings done, exit $rc"
exit "$rc"
