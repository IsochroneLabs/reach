#!/usr/bin/env bash
# University source crawls, once per semester on the server (notes N24, N30, N31; extension plan F3).
# Started by reach-sources.service (reach-sources.timer, 15 March and 15 September, 01:00 Europe/Berlin) as reach-deploy.
# Runs in the pipeline image of the verified release, in this order:
#   alma crawl          day view of the reference week (pages on disk are reused)
#   uni_buildings crawl official building list and pages (pages on disk are reused)
#   alma_courses crawl  modules tab of every course not yet on disk
# Pages already on disk are never fetched again, so a repeated run costs a few requests; a new
# semester starts when `alma.semester` and `alma.reference_week` change in config/config.yaml.
# Raw pages land in data/raw/. The reviewed tables (config/campus_buildings.csv,
# config/programmes.csv, config/university_buildings.csv) are rebuilt and committed by hand with
# `programmes build` and `uni_buildings build` (reviewed like any config change).
# Shares /opt/reach/refresh.lock with the refresh and the listings job.
# Installed by hand at /opt/reach/bin/sources.sh (docs/deployment.md, Scheduled jobs).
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
  echo "$(date -Iseconds) refresh lock held; source crawls skipped"
  exit 0
fi

run() {
  "${compose[@]}" run --rm --no-deps -T --interactive=false \
    --user "$(id -u):$(id -g)" --entrypoint python pipeline -m "$@"
}

echo "$(date -Iseconds) source crawls, release $REACH_RELEASE_SHA"
failed=()
# Each crawl runs even if an earlier one failed; the job fails at the end with the list.
run reach_pipeline.alma crawl --config config/config.yaml || failed+=(alma)
run reach_pipeline.uni_buildings crawl --config config/config.yaml || failed+=(uni_buildings)
run reach_pipeline.alma_courses crawl --config config/config.yaml || failed+=(alma_courses)

rc=0
if ((${#failed[@]})); then
  rc=1
  # notify never raises; FAILURE_WEBHOOK_URL comes from the server .env via the pipeline service.
  "${compose[@]}" run --rm --no-deps -T --interactive=false --entrypoint python pipeline \
    -c 'import sys; from reach_pipeline import notify; notify.failure(sys.argv[1])' \
    "reach weekly source crawls failed: ${failed[*]} (release $REACH_RELEASE_SHA)" || true
fi
echo "$(date -Iseconds) source crawls done, failed: ${failed[*]:-none}"
exit "$rc"
