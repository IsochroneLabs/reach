#!/usr/bin/env bash
# Runs on the server (netcup VPS) via SSH, or on an isolated runner during the rollback drill.
set -euo pipefail
umask 077

root=${REACH_DEPLOY_ROOT:-/opt/reach}
project=${REACH_COMPOSE_PROJECT:-reach}
export REACH_DATA_DIR="$root/data"
command=$1
state="$root/verified-release"

if [[ $command == previous ]]; then
  test -r "$root/.env"
  docker network inspect "${REACH_EDGE_NETWORK:-reach-edge}" >/dev/null
  if [[ -f $state ]]; then
    cat "$state"
  fi
  exit
fi

sha=$2
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid release SHA." >&2; exit 1; }
export REACH_RELEASE_SHA=$sha
release="$root/releases/$sha"
compose=(docker compose --project-name "$project" --env-file "$root/.env" -f "$release/compose.prod.yaml")

routers=()
if [[ -s $REACH_DATA_DIR/valhalla/valhalla_tiles.tar ]]; then
  routers+=(valhalla)
fi
if [[ -s $REACH_DATA_DIR/otp/graph.obj ]]; then
  routers+=(otp)
fi

case "$command" in
  stage)
    archive="$root/incoming-$sha.tar"
    if [[ ! -d $release ]]; then
      mkdir -p "$root/releases" "$REACH_DATA_DIR"
      stage=$(mktemp -d "$root/releases/.staging.XXXXXX")
      trap 'rm -rf -- "$stage"' EXIT
      tar -xf "$archive" -C "$stage" --no-same-owner --no-same-permissions
      test -f "$stage/compose.prod.yaml"
      test -f "$stage/config/production.yaml"
      mv "$stage" "$release"
      trap - EXIT
    fi
    rm -f -- "$archive"
    "${compose[@]}" --profile '*' config --quiet
    ;;
  pull)
    "${compose[@]}" pull --policy "${3:-always}" db api pipeline "${routers[@]}"
    ;;
  activate|restore)
    "${compose[@]}" up -d --no-recreate --pull never --wait --wait-timeout 90 db
    if [[ $command == activate ]]; then
      "${compose[@]}" run --rm --no-deps --pull never migrate
    fi
    "${compose[@]}" up -d --no-deps --pull never --wait --wait-timeout 180 api "${routers[@]}"
    # LGL 3D map data (notes N48): built once in the background (hours; resumable, one run at a
    # time); the map uses it as soon as parts are there and works without it
    # (the rollback drill sets REACH_LGL3D_BUILD=0: it must not download 19 GB)
    if [[ $command == activate && ${REACH_LGL3D_BUILD:-1} == 1 && ! -f $REACH_DATA_DIR/lgl3d/.complete ]]; then
      "${compose[@]}" run -d --rm --no-deps --pull never --name "$project-lgl3d-$(date +%s)" lgl3d \
        || echo "LGL 3D data job not started (it may already run)." >&2
    fi
    ;;
  stop-api)
    "${compose[@]}" stop api
    ;;
  record)
    version=$3
    [[ $version =~ ^[0-9a-f-]{36}$ ]] || { echo "Invalid Worker version ID." >&2; exit 1; }
    printf '%s %s\n' "$sha" "$version" > "$state.new"
    mv "$state.new" "$state"
    ;;
  clear)
    if [[ -f $state ]] && read -r recorded _ < "$state" && [[ $recorded == "$sha" ]]; then
      rm -- "$state"
    fi
    ;;
  *)
    echo "Unknown backend operation: $command" >&2
    exit 1
    ;;
esac
