#!/usr/bin/env bash
# Driver for release.sh using real Compose containers and a local static frontend.
set -euo pipefail

scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

backend() {
  bash "$scripts/backend.sh" "$@"
}

compose() {
  local sha=$1
  shift
  REACH_RELEASE_SHA="$sha" REACH_DATA_DIR="$REACH_DEPLOY_ROOT/data" docker compose \
    --project-name "$REACH_COMPOSE_PROJECT" --env-file "$REACH_DEPLOY_ROOT/.env" \
    -f "$REACH_DEPLOY_ROOT/releases/$sha/compose.prod.yaml" "$@"
}

show_frontend() {
  ln -sfn "$REACH_DEPLOY_ROOT/site/$1" "$REACH_DEPLOY_ROOT/site/active"
}

version() {
  local sha=$1
  printf '%s-%s-%s-%s-%s\n' "${sha:0:8}" "${sha:8:4}" "${sha:12:4}" "${sha:16:4}" "${sha:20:12}"
}

drill() {
  local good=$1 server
  export REACH_DEPLOY_ROOT
  REACH_DEPLOY_ROOT=$(mktemp -d)
  export REACH_COMPOSE_PROJECT
  REACH_COMPOSE_PROJECT="reach-drill-${REACH_DEPLOY_ROOT##*.}"
  REACH_COMPOSE_PROJECT=${REACH_COMPOSE_PROJECT,,}
  export REACH_EDGE_NETWORK="$REACH_COMPOSE_PROJECT-edge"
  export REACH_IMAGE_PREFIX="$REACH_COMPOSE_PROJECT"
  export REACH_DRILL_BAD_SHA
  REACH_DRILL_BAD_SHA=$(printf 'rollback drill after %s\n' "$good" | git hash-object --stdin)
  export REACH_DRILL_ORIGIN=http://127.0.0.1:4173
  # no LGL 3D data build in the drill (hours, 19 GB of downloads; notes N48)
  export REACH_LGL3D_BUILD=0
  # Keep the rehearsal rollback output away from the workflow's production summary.
  export GITHUB_OUTPUT="$REACH_DEPLOY_ROOT/drill.outputs"

  cleanup() {
    if [[ -f $REACH_DEPLOY_ROOT/releases/$1/compose.prod.yaml ]]; then
      compose "$1" down --volumes || true
    fi
    docker network rm "$REACH_EDGE_NETWORK" >/dev/null 2>&1 || true
    kill "$2" 2>/dev/null || true
    rm -rf -- "$REACH_DEPLOY_ROOT"
  }
  mkdir "$REACH_DEPLOY_ROOT/site"
  python3 -m http.server 4173 --bind 127.0.0.1 \
    --directory "$REACH_DEPLOY_ROOT/site/active" > "$REACH_DEPLOY_ROOT/http.log" 2>&1 &
  server=$!
  trap "cleanup '$good' '$server'" EXIT

  docker network create "$REACH_EDGE_NETWORK" >/dev/null
  cat > "$REACH_DEPLOY_ROOT/.env" <<'EOF'
POSTGRES_PASSWORD=drill-only
APP_READ_PASSWORD=drill-only
PIPELINE_WRITE_PASSWORD=drill-only
DATABASE_URL_ADMIN=postgresql://postgres:drill-only@db:5432/reach
DATABASE_URL_API=postgresql://app_read:drill-only@db:5432/reach
DATABASE_URL_PIPELINE=postgresql://pipeline_write:drill-only@db:5432/reach
EOF
  docker pull imresamu/postgis:18-3.6
  docker build --build-arg BUILD_SHA="$good" -f infra/pipeline.Dockerfile \
    -t "$REACH_IMAGE_PREFIX-pipeline:$good" .
  docker tag "$REACH_IMAGE_PREFIX-pipeline:$good" "$REACH_IMAGE_PREFIX-pipeline:$REACH_DRILL_BAD_SHA"

  for sha in "$good" "$REACH_DRILL_BAD_SHA"; do
    docker build --build-arg BUILD_SHA="$sha" -f infra/api.Dockerfile -t "$REACH_IMAGE_PREFIX-api:$sha" .
    # The second API is healthy at its own SHA. Its frontend advertises the wrong SHA.
    VITE_BUILD_SHA="$good" npm --prefix web run build -- \
      --outDir "$REACH_DEPLOY_ROOT/site/$sha" --emptyOutDir
  done

  bash "$scripts/release.sh" "$good" "$scripts/drill.sh"
  compose "$good" exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d reach -c \
    'CREATE TABLE drill_marker (id integer); INSERT INTO drill_marker VALUES (42);'
  if bash "$scripts/release.sh" "$REACH_DRILL_BAD_SHA" "$scripts/drill.sh"; then
    echo "The deliberately broken deployment unexpectedly passed." >&2
    return 1
  fi
  test -f "$REACH_DEPLOY_ROOT/bad-api-served"
  grep -Fx "rollback_sha=$good" "$GITHUB_OUTPUT"
  test "$(compose "$good" exec -T db psql -At -U postgres -d reach \
    -c 'SELECT id FROM drill_marker')" = 42
  echo "Both components served $good after rollback, with the PostGIS test row preserved."
}

case "$1" in
  run)
    drill "$2"
    ;;
  baseline)
    state=$(backend previous)
    if [[ -n $state ]]; then
      read -r sha version <<< "$state"
      printf '%s %s %s\n' "$sha" "$sha" "$version"
    else
      echo '- - -'
    fi
    ;;
  prepare)
    tar -cf "$REACH_DEPLOY_ROOT/incoming-$2.tar" compose.prod.yaml config
    backend stage "$2"
    ;;
  deploy-frontend)
    show_frontend "$2"
    ;;
  deploy-backend)
    backend activate "$2"
    ;;
  verify)
    compose "$3" exec -T api python -c \
      "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/api/health').read().decode())" |
      jq -e --arg sha "$3" '.status == "ok" and .build_sha == $sha' >/dev/null
    if [[ $3 == "$REACH_DRILL_BAD_SHA" ]]; then
      touch "$REACH_DEPLOY_ROOT/bad-api-served"
    fi
    html=$(curl -fsS --retry 3 --retry-connrefused --max-time 5 "$REACH_DRILL_ORIGIN")
    [[ $html == *"<meta name=\"build-sha\" content=\"$2\""* ]]
    ;;
  record)
    backend record "$2" "${3:-$(version "$2")}"
    ;;
  restore-backend)
    if [[ $2 == - ]]; then
      backend stop-api "$3"
    else
      backend restore "$2"
    fi
    ;;
  restore-frontend)
    if [[ $2 != - ]]; then
      read -r sha _ < "$REACH_DEPLOY_ROOT/verified-release"
      test "$2" = "$(version "$sha")"
      show_frontend "$sha"
    fi
    ;;
  clear)
    backend clear "$2"
    ;;
  *)
    echo "Unexpected drill operation: $1" >&2
    exit 1
    ;;
esac
