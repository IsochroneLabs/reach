#!/usr/bin/env bash
# Weekly Google Maps place details crawl on the server (notes N38, N40, N43).
# Started by reach-places.service (reach-places.timer, Friday 22:00 Europe/Berlin) as reach-deploy.
# Crawls the destinations of the latest run into data/places/<snapshot>/ with
# config/places-crawl.yaml, the only config that switches `place_media` on. `publish` and the API
# keep reading config.yaml/production.yaml where it is off: the data is collected, not published.
# Places already in the last snapshot are not asked again, so a normal week asks only about new
# destinations; a crawl that stopped (block, timeout) continues the next week.
# Shares /opt/reach/refresh.lock with the other scheduled jobs.
# Installed by hand at /opt/reach/bin/places.sh (docs/deployment.md, Scheduled jobs).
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
  echo "$(date -Iseconds) another scheduled job holds the lock; place crawl skipped"
  exit 0
fi

echo "$(date -Iseconds) place crawl, release $REACH_RELEASE_SHA"
rc=0
"${compose[@]}" run --rm --no-deps -T --interactive=false \
  --user "$(id -u):$(id -g)" --entrypoint python pipeline \
  -m reach_pipeline.places.crawl --config config/places-crawl.yaml || rc=$?

if [[ $rc -ne 0 ]]; then
  # notify never raises; FAILURE_WEBHOOK_URL comes from the server .env via the pipeline service.
  "${compose[@]}" run --rm --no-deps -T --interactive=false --entrypoint python pipeline \
    -c 'import sys; from reach_pipeline import notify; notify.failure(sys.argv[1])' \
    "reach weekly place crawl failed (exit $rc, release $REACH_RELEASE_SHA)" || true
fi
echo "$(date -Iseconds) place crawl done, exit $rc"
exit "$rc"
