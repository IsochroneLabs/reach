#!/usr/bin/env bash
# Weekly data refresh on the server (S3.1): the refresh sequence of docs/deployment.md
# ("Pipeline on the server") without an operator. Started by reach-refresh.service
# (reach-refresh.timer, Sunday 03:00 Europe/Berlin) as reach-deploy.
# acquire (OSM, GTFS, Zensus) → validate → tiles → transit → travel times → result validation →
# publish → cleanup. `publish` switches `current` only after result validation passed, so a
# failed run leaves the live data untouched. Takes /opt/reach/refresh.lock for the whole run.
# Installed by hand at /opt/reach/bin/refresh.sh. Keep the steps in sync with the runbook.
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
  -f "$release/compose.prod.yaml" --profile pipeline --profile routing)

exec 9>"$root/refresh.lock"
if ! flock -n 9; then
  echo "$(date -Iseconds) another scheduled job holds the lock; refresh skipped"
  exit 0
fi

run_id=${REACH_RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)}
[[ $run_id =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
run_dir="$REACH_DATA_DIR/runs/$run_id"
current=start
printf 'Refresh run %s, release %s\n' "$run_id" "$REACH_RELEASE_SHA"

on_error() {
  local rc=$?
  # notify never raises; FAILURE_WEBHOOK_URL comes from the server .env via the pipeline service.
  "${compose[@]}" run --rm --no-deps -T --interactive=false --entrypoint python pipeline \
    -c 'import sys; from reach_pipeline import notify; notify.failure(sys.argv[1])' \
    "reach weekly refresh failed: run $run_id, step $current (exit $rc), release $REACH_RELEASE_SHA" \
    || true
  exit "$rc"
}
trap on_error ERR

stage() {
  current=$1
  # Match the host owner's UID so the same files are writable by the operator and the pipeline.
  "${compose[@]}" run --rm --no-deps -T --interactive=false \
    --user "$(id -u):$(id -g)" pipeline "$@" --run-id "$run_id"
}

stage acquire
REACH_MEM_PIPELINE=7g stage validate
stage tiles check
current=tiles-build
valhalla_dir="$REACH_DATA_DIR/valhalla"
flag="$run_dir/tiles/rebuild_needed"
if [[ -f $flag ]]; then
  # Read only the fields needed by the host. PBF in the flag is relative to the pipeline container.
  bbox=$(sed -n 's/^BBOX=//p' "$flag")
  elevation=$(sed -n 's/^ELEVATION=//p' "$flag")
  fingerprint=$(sed -n 's/^SHA256=//p' "$flag")
  [[ $fingerprint =~ ^[0-9a-f]{64}$ ]]
  [[ $elevation == true && -n $bbox ]]
  valhalla_image=$("${compose[@]}" config --images valhalla)
  mkdir -p "$valhalla_dir/build" "$valhalla_dir/elevation"
  ln -f "$run_dir/validate/routing.osm.pbf" "$valhalla_dir/build/routing.osm.pbf"
  time docker run --rm --memory 5g --memory-swap 5g \
    -v "$release/config:/valhalla/config:ro" \
    -v "$valhalla_dir/build:/data/valhalla" \
    -v "$valhalla_dir/elevation:/data/valhalla/elevation" \
    --entrypoint sh "$valhalla_image" -euc '
      valhalla_build_elevation -b "$1" -o /data/valhalla/elevation -p 2
      rm -rf /data/valhalla/tiles
      valhalla_build_tiles -c /valhalla/config/valhalla.json /data/valhalla/routing.osm.pbf
      valhalla_build_extract -c /valhalla/config/valhalla.json -O
      rm -rf /data/valhalla/tiles
      printf "Tile builder peak bytes: "
      cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo unavailable
    ' sh "$bbox"
  test -s "$valhalla_dir/build/valhalla_tiles.tar"
  if [[ -f $valhalla_dir/valhalla_tiles.tar ]]; then
    cp -p "$valhalla_dir/valhalla_tiles.tar" "$valhalla_dir/valhalla_tiles.prev.tar"
  fi
  mv -f "$valhalla_dir/build/valhalla_tiles.tar" "$valhalla_dir/valhalla_tiles.tar"
  "${compose[@]}" up -d --no-deps --force-recreate --wait valhalla
  printf '%s\n' "$fingerprint" > "$valhalla_dir/tiles_source.sha256"
else
  "${compose[@]}" up -d --no-deps --wait valhalla
fi
stage tiles verify

stage transit prepare
current=otp-build
otp_dir="$REACH_DATA_DIR/otp"
otp_build="$run_dir/transit"
otp_image=$("${compose[@]}" config --images otp)
mkdir -p "$otp_dir"
time docker run --rm --network none --memory 4g --memory-swap 4g \
  -e JAVA_OPTS=-Xmx3g -v "$otp_build:/var/opentripplanner" "$otp_image" --build --save
test -s "$otp_build/graph.obj"
if [[ -f $otp_dir/graph.obj ]]; then
  cp -p "$otp_dir/graph.obj" "$otp_dir/graph.prev.obj"
  cp "$otp_dir/router-config.json" "$otp_dir/router-config.prev.json"
fi
cp "$otp_build/router-config.json" "$otp_dir/router-config.json"
mv -f "$otp_build/graph.obj" "$otp_dir/graph.obj"
"${compose[@]}" up -d --no-deps --force-recreate --wait otp
stage transit verify
stage travel_times
stage validate_results

# Reset routing worker memory before loading PostGIS; the routing artifacts stay mounted.
current=restart-routing
"${compose[@]}" restart valhalla otp
"${compose[@]}" up -d --no-deps --wait valhalla otp
read -r verified_sha _ < "$root/verified-release"
[[ $verified_sha == "$REACH_RELEASE_SHA" ]]
stage publish
stage cleanup
echo "$(date -Iseconds) refresh $run_id done"
