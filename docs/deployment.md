# Deployment — reach

> **Status:** v1.3 draft (7 Dec 2026). How code reaches users: environments, workflows, secrets,
> required checks and the server runbook. Architecture: [`architecture.md`](architecture.md) §11.
> Cloudflare product checked in S0.5 (Workers static assets); server and access settled on
> 23 Nov 2026 (architecture O18–O21): Cloudflare Tunnel, own domain; the server is a netcup VPS
> since 7 Dec 2026 (O18, notes N45).

## Principles

- Nobody deploys by hand. Work happens on topic branches → draft PR into `dev`; a release PR
  `dev` → `main` (2 approvals) is the only way to production.
- The push to `main` runs `deploy.yml`, which deploys everything, checks that it works and rolls
  back if not.
- Secrets are created by a team member, never by an agent, and never printed in logs.
- Data never passes through GitHub or Cloudflare; the data refresh runs on the server.
- PostGIS, Valhalla and the transit engine are never reachable from the internet.

## Environments

| Environment | Frontend | Backend | Data |
|---|---|---|---|
| Local | `cd web && npm run dev` (proxies `/api` to the local API) | `make up` | test clip or Tübingen |
| CI | build + Playwright with API fixtures | disposable PostGIS for contract tests; Docker builds without push | fixtures in the repo |
| Preview | Cloudflare Workers Preview `pr-<number>` per same-repository PR, `dev` for the dev branch, `deploy-test` for a dispatch test | production API, read-only (O21) | production |
| Production | Cloudflare Worker `reach` at `reach-tuebingen.de` (fallback `reach.<subdomain>.workers.dev`) | Debian on the netcup VPS at `api.reach-tuebingen.de` through the Cloudflare Tunnel (O18–O19) | weekly refresh on the server (S3.1) |

## Cloudflare product and billing (checked 22 Nov 2026)

The frontend is a **Worker with static assets** (`web/wrangler.jsonc`: `assets.directory = ./dist`,
`not_found_handling = single-page-application`, empty `previews` block), not Cloudflare Pages.
Workers static assets is the settled choice for this static Vite SPA. Cloudflare's current billing
docs say static asset requests are free and unlimited, with no asset storage charge. A request
that invokes Worker code is billed under Workers pricing; we do not currently need request-time
Worker code. Pages static requests are also free, so billing alone does not distinguish the two.
See [Workers static asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/),
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), and
[Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/). Recheck
pricing if request-time Worker logic or another paid Cloudflare product is added.

Previews: `wrangler preview --name <name>` creates or
updates a Preview of the same Worker at `<name>-reach.<subdomain>.workers.dev` with its own
settings; Preview URLs are public ([Previews](https://developers.cloudflare.com/workers/previews/)).
The production URL is `https://reach-tuebingen.de`. The Worker also serves
`reach.<subdomain>.workers.dev`. Both workflow paths pin Wrangler to `WRANGLER_VERSION`.
Preview jobs use the pinned [Wrangler action](https://github.com/cloudflare/wrangler-action).
Production calls Wrangler directly for publish and explicit version rollback.

## Workflows

### `ci.yml`

Triggers: pull requests, push to `dev`, and `workflow_call` from `deploy.yml` (input `ref` = the
SHA being deployed). Jobs (names become the required checks):

| Job | Does |
|---|---|
| `python` | installs `osmium-tool`, `uv sync --frozen`, `ruff check`, `ruff format --check`, `pytest` |
| `db-contract` | `pytest -m db` against a disposable `postgis/postgis:18-3.7` service container (the production image, pinned by digest) |
| `web-e2e (desktop)`, `web-e2e (mobile)` | Playwright with API fixtures in parallel Chromium jobs, with `npm ci` on each runner. The desktop job also runs lint and the regular web build. Each failed project uploads its own report. |
| `web` | Required check that passes when both `web-e2e` jobs succeed. Preview builds depend on this check, and production depends on the reusable CI workflow passing. |
| `docker-build (api)`, `docker-build (pipeline)` | build the images without push (GitHub Actions cache) |
| `preview-build`, `preview` | `preview-build` builds the web app without any secret and uploads `dist/`; `preview` gets only `web/wrangler.jsonc` and that artifact and runs `wrangler preview --name pr-<number>` (PR) or `--name dev` (push to `dev`), so the project's npm packages never run next to the Cloudflare token (security review M6); checks that the URL serves this SHA; URL in the run summary and as deployment URL. Skipped for fork PRs and inside `deploy.yml`; **passes with a warning while `CLOUDFLARE_API_TOKEN` is missing** in the environment `preview` |

### `deploy.yml`

A release PR merge triggers `deploy.yml` through a push to `main`. Manual dispatch accepts an
optional full `sha` (default: selected branch head) and the targets below. The workflow serializes
deploys with `concurrency: deploy` and every job declares its permissions.

| Target | Flow |
|---|---|
| `production` | Runs from `main` with a SHA reachable from `main`. CI checks the SHA and publishes both GHCR images with its full SHA. `web-build` builds the frontend without any secret. The production job runs no project npm code (security review M5): it installs Wrangler from `infra/deploy/wrangler/package-lock.json` with `--ignore-scripts`, checks that the server's deploy gate matches this workflow (`checksums`), and lets the server stage the Compose spec and config of the SHA, which the server fetches from the repository itself, and the images. It deploys the Worker, runs migrations through the release pipeline image, then starts the release API. The canonical frontend must serve the build SHA, the public API must return the same `build_sha` and allow the canonical frontend origin. `smoke-production` then runs the Playwright smoke test against the live site, again without secrets. |
| `preview` (default) | Runs CI; `frontend-build` builds without secrets, `frontend` deploys the Cloudflare Preview `deploy-test` with `PREVIEW_API_BASE`; Playwright checks it and the result is reported. |
| `drill` | Runs CI and uses a disposable Compose project and a loopback web server on the runner. It deploys a healthy release, deliberately fails the next release's frontend SHA check, then verifies both components were restored and a PostGIS row survived. The drill uses no Cloudflare, GHCR or ProDesk credentials. |

The server records the last verified SHA and its Cloudflare Worker version in
`/opt/reach/verified-release` after both components pass. On a deployment or verification
failure (served SHA, API health, CORS), the workflow attempts both recoveries and checks the
restored pair. A failure of the later browser test (`smoke-production`) does not roll back on its
own: the report notifies the team, and a dispatch of the previous verified SHA restores it
(Release and recovery, step 4). It activates the saved Compose
bundle and rolls the Worker back by explicit version ID. It preserves the PostGIS volume,
routing data and applied migrations. Keep release migrations compatible with the preceding API
so it can run against the migrated database.

The first release captures the active production Worker version when one exists. On failure it
restores that version and stops the candidate API. If there was no active version, the candidate
frontend may remain served until the run can be retried. The report stays failed after a rollback
and shows the restored SHA after verification. Production and preview failures notify
`TEAM_WEBHOOK_URL` when configured.

## Secrets, variables and settings

Created by a team member, never by an agent. Names are fixed here; values never appear in the
repository or in logs.

### Cloudflare (once)

1. Account: Workers & Pages → set the `workers.dev` subdomain (shown on first visit).
2. API token: My Profile or Manage Account → **Account API Tokens** → Create Token → template
   **Edit Cloudflare Workers** (as recommended in Cloudflare's
   [GitHub Actions guide](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/))
   → Account Resources: only the team account. For the production token, grant
   **Zone → Workers Routes → Write** on `reach-tuebingen.de` for the custom domain.
   Create the tokens with an expiry and put them in the matching GitHub environments.
   [Workers permissions](https://developers.cloudflare.com/workers/authorization/workers/)
3. Account ID: Workers & Pages overview, right column.
4. Confirm the zone `reach-tuebingen.de` is active in the Worker account. Check
   that the apex is available for the `reach` Worker's **Custom Domain**.
   The production workflow attaches the hostname from `WEB_URL` using Wrangler.
5. In Zero Trust → Networks → Tunnels, create a remotely managed Cloudflared tunnel named
   `reach`. Record its connector token in the server's `CLOUDFLARE_TUNNEL_TOKEN`.
6. Under the tunnel's published application routes, add
   `api.reach-tuebingen.de` → `http://api:8000` and
   `ssh.reach-tuebingen.de` → `ssh://host.docker.internal:22`. Use the tunnel's Docker
   host-gateway address for SSH. The public API route serves the application.
7. In Access → Service credentials, create the `github-deploy` service token. In
   Access → Applications, create a self-hosted application for `ssh.reach-tuebingen.de`.
   Add a **Service Auth** policy whose Include rule is the `github-deploy` token. Put the
   client ID and secret in the GitHub `production` environment. Socke uses admin SSH (below) for
   administration. The runner client receives the token through `TUNNEL_SERVICE_TOKEN_ID`
   and `TUNNEL_SERVICE_TOKEN_SECRET`.

### GitHub (Settings → Environments)

**`production`** — Deployment branches: *Selected branches* → `main` only.

| Name | Kind | Purpose | Needed from |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | `wrangler deploy` of the frontend and rollback | S0.6 |
| `CLOUDFLARE_ACCOUNT_ID` | variable | target account for Wrangler | S0.6 |
| `TEAM_WEBHOOK_URL` | secret | failure message of deploy and rollback (incoming webhook, posting only); optional, a warning if missing | S0.6 |
| `WEB_URL` | variable | canonical frontend and smoke URL, `https://reach-tuebingen.de` | S1.5 |
| `API_BASE` | variable | `https://api.reach-tuebingen.de/api` (include `/api`, omit trailing slash) | S1.5 |
| `DEPLOY_HOST` | variable | `ssh.reach-tuebingen.de` | S1.5 |
| `DEPLOY_USER` | variable | deploy user on the server (`reach-deploy`) | S1.5 |
| `DEPLOY_SSH_KEY` | secret | private key of the deploy user (ed25519, used only by `deploy.yml`) | S1.5 |
| `DEPLOY_KNOWN_HOSTS` | secret | `ssh.reach-tuebingen.de ssh-ed25519 <public-key>`, obtained on the Debian host over admin SSH | S1.5 |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | secrets | Client ID and secret of the `github-deploy` Access service token | S1.5 |

**`preview`** — Deployment branches: *No restriction* (PR branches and `dev` deploy previews).

| Name | Kind | Purpose | Needed from |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | `wrangler preview` in `ci.yml` and preview dispatches | S0.5 |
| `CLOUDFLARE_ACCOUNT_ID` | variable | target account | S0.5 |
| `PREVIEW_API_BASE` | variable | Set to `https://api.reach-tuebingen.de/api` after the first production deploy (O21) | S1.5 |
| `TEAM_WEBHOOK_URL` | secret | failure message of preview dispatches | optional |

Risk: a secret in `preview` is usable by workflows on any branch of this repository; fork PRs
cannot use it. The workflows build without the token (`preview-build`, `frontend-build`), so a
compromised npm package cannot read it, but a teammate's branch could still change the workflow
itself. **Before the first production deploy** (security review M6, replaces the acceptance in
notes N12): the `preview` token must not be able to touch the production Worker. Cloudflare API
tokens with *Workers Scripts → Edit* cover a whole account, so previews get their **own
Cloudflare account** (free plan): its token and account ID go into `preview`, the production
account's token only into `production`. `CORS_ORIGIN_REGEX` on the server then names the
preview account's `workers.dev` subdomain. Required reviewers on `preview` would stop every PR
preview instead.

**Repository settings:** Actions → General → Workflow permissions: *Read repository contents*
(jobs ask for more themselves). GHCR: the first `images` run creates the packages `reach-api` and
`reach-pipeline` in the organisation; the organisation must allow members/Actions to create
packages. Public packages are pullable anonymously. For private packages, the server's deploy
account needs a classic token with `read:packages` and read access to both packages.

### Server `.env` (never in GitHub)

| Name | Purpose |
|---|---|
| `POSTGRES_PASSWORD` | PostGIS superuser (migrations only) |
| `APP_READ_PASSWORD`, `PIPELINE_WRITE_PASSWORD`, `SUPERVISOR_READ_PASSWORD` | DB roles (`supervisor_read` [VERIFY], A5) |
| `FAILURE_WEBHOOK_URL` | Failure message of the scheduled refresh |
| `DATABASE_URL_API`, `DATABASE_URL_PIPELINE`, `DATABASE_URL_ADMIN` | Connections as `app_read`, `pipeline_write`, and the Postgres superuser. Use Docker hostname `db`, port 5432, and the same database for all three. URL-encode password characters in each DSN. |
| `CORS_ORIGIN_REGEX` | Copy the anchored pattern from `.env.example` and substitute the account's `workers.dev` subdomain for `example-account`. |
| `CLOUDFLARE_TUNNEL_TOKEN` | Token of the tunnel `reach` for the `cloudflared` service (O19) |
| `REACH_ENVIRONMENT` | `production`: the Docker targets of the Makefile refuse to run on the server (they drive `compose.yaml`) |
| `REACH_REPO_URL` | `https://github.com/IsochroneLabs/reach`: the deploy gate fetches release files from its `main` only |
| `REACH_MEM_*`, `REACH_LOG_MAX_SIZE`, `REACH_LOG_MAX_FILES` | optional: memory limit per container and log rotation of `compose.prod.yaml` (defaults in `.env.example`) |

All variables with comments: [`.env.example`](../.env.example).

## Required status checks on `dev`

Set after the S0.5 PR has run once (Settings → Branches → `dev` → Require status checks): `python`,
`db-contract`, `web`, `docker-build (api)`, `docker-build (pipeline)`. `preview` stays optional
(fork PRs skip it).

## Release procedure

1. Release PR `dev` → `main`, title `chore(release): vX.Y.Z`: moves `Unreleased` in
   `CHANGELOG.md` to a version section, bumps the versions; body lists what changes for users.
2. Socke and Juju approve; a human merges.
3. `deploy.yml` deploys; the run summary is linked in the release notes. Tags and GitHub Releases
   only on explicit instruction.

## Server runbook (netcup VPS)

The server is a netcup VPS Lite 3 G12.5s (architecture O18) with a public IPv4 and IPv6. *Admin
SSH* below means SSH to that public address as an administrator with a key; `SERVER_ADDR` is the
address or a DNS name for it. The netcup remote console (Server Control Panel) is the break-glass
access when SSH is locked out.

### One-time preparation by Socke

0. **Base system.** Install the Debian image from the Server Control Panel, create an
   administrator account with an SSH key, then in `/etc/ssh/sshd_config` set
   `PasswordAuthentication no` and `PermitRootLogin no`. Enable the host firewall so only SSH
   comes in, and automatic security updates:

   ```sh
   sudo apt-get install -y ufw unattended-upgrades
   sudo ufw default deny incoming && sudo ufw default allow outgoing
   sudo ufw allow OpenSSH && sudo ufw enable
   ```

   Docker bypasses `ufw` for published ports; `compose.prod.yaml` publishes none, and none may be
   added (AGENTS.md rule 10). Add swap (the budget in architecture §12 assumes it), install
   Docker Engine and the Compose plugin from Docker's Debian repository, `git`, and create the
   `reach-deploy` user in the `docker` group. Take a netcup snapshot when this step is done.
1. Confirm Docker and Compose start on boot and `reach-deploy` can run
   `docker info` over admin SSH. Keep SSH key authentication only. `reach-deploy` is in the `docker` group, which is as good as root, so its
   deploy key may only run the deploy gate (step 2a). Confirm Debian's SSH service accepts
   connections from Docker's host-gateway address on port 22 (the `ufw` rule above allows
   it). Use admin SSH for setup and the remote console for break-glass administration.
2. On Debian, run the commands below as the administrator. Record the Ed25519 host
   key fingerprint and use the exact second line as the GitHub secret `DEPLOY_KNOWN_HOSTS`.

   ```sh
   sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   sudo awk '{print "ssh.reach-tuebingen.de", $1, $2}' /etc/ssh/ssh_host_ed25519_key.pub
   sudo install -d -m 0750 -o reach-deploy -g "$(id -gn reach-deploy)" /opt/reach /opt/reach/tunnel
   ```

2a. **Deploy key** (security review H2). The key in `DEPLOY_SSH_KEY` runs only
   [`infra/deploy/ssh-gate.sh`](../infra/deploy/ssh-gate.sh): it accepts the backend
   operations of the workflow (`previous`, `checksums`, `stage`, `pull`, `activate`,
   `restore`, `stop-api`, `record`, `clear`) with validated arguments and nothing else, and
   `stage` fetches `compose.prod.yaml` and `config/` of the SHA from `REACH_REPO_URL` itself,
   refusing SHAs that are not on `main`. A leaked key can therefore neither open a shell nor
   upload its own Compose file. The server needs `git` and outbound HTTPS to GitHub. Install
   both scripts root-owned from the merged commit `MAIN_SHA` (admin SSH, as the administrator, from a
   checkout of the repository), then restrict the key in
   `~reach-deploy/.ssh/authorized_keys`:

   ```sh
   sudo install -d -m 0755 -o root -g root /opt/reach/bin
   git show "$MAIN_SHA:infra/deploy/ssh-gate.sh" | sudo tee /opt/reach/bin/ssh-gate.sh >/dev/null
   git show "$MAIN_SHA:infra/deploy/backend.sh" | sudo tee /opt/reach/bin/backend.sh >/dev/null
   sudo chown root:root /opt/reach/bin/*.sh && sudo chmod 0755 /opt/reach/bin/*.sh
   # one line in authorized_keys, the public key of DEPLOY_SSH_KEY:
   # restrict,command="/opt/reach/bin/ssh-gate.sh" ssh-ed25519 AAAA… github-deploy
   ```

   The production job compares the server's copies with its own (`checksums`) before it
   changes anything. When a release changes `ssh-gate.sh` or `backend.sh`, its first run stops
   at that check: reinstall both from the merged commit as above and re-run the workflow.

3. After the S1.5 PR merges, use its full merge SHA as `S15_SHA` to copy the tunnel's
   Compose spec over admin SSH, with the server's address as `SERVER_ADDR`.

   ```sh
   git show "$S15_SHA:compose.prod.yaml" |
     ssh "reach-deploy@$SERVER_ADDR" 'umask 077; cat > /opt/reach/tunnel/compose.prod.yaml'
   ```

4. As `reach-deploy` on Debian, create `/opt/reach/.env` from the configuration names above
   and `.env.example`. Start with `umask 077`. Fill in the Cloudflare Tunnel token and the
   database passwords and DSNs, and set `S15_SHA` to the same SHA as in step 3.

   ```sh
   chmod 600 /opt/reach/.env
   docker network inspect reach-edge >/dev/null 2>&1 || docker network create reach-edge
   REACH_RELEASE_SHA="$S15_SHA" docker compose --project-name reach-tunnel \
     --env-file /opt/reach/.env -f /opt/reach/tunnel/compose.prod.yaml \
     up -d --wait --wait-timeout 120 cloudflared
   ```

   The SHA supplies Compose interpolation. Only the tunnel starts in this command. Check
   its connector is healthy in Zero Trust. The API route starts serving after the first
   release. The tunnel project stays running when the release workflow changes app services.
   Update its Compose spec and rotate its token over admin SSH.

   For private packages, set `GHCR_USER` to the GitHub account with package read access and
   run this in the deploy user's shell. Enter the classic `read:packages` token at the
   silent prompt. GitHub Actions uses its own `GITHUB_TOKEN` for publication.

   ```bash
   read -rs -p 'GHCR read token: ' GHCR_READ_TOKEN
   printf '\n'
   printf '%s' "$GHCR_READ_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin
   unset GHCR_READ_TOKEN
   ```

5. Create or update the GitHub `production` and `preview` environments using the tables
   above. Verify the production branch rule is `main` only. If the registry is private,
   verify the deploy account's Docker login can pull both packages. From a separate client,
   test the Access token and pinned host key with the same pinned client version as
   [the deploy workflow](../.github/workflows/deploy.yml). Set
   `TUNNEL_SERVICE_TOKEN_ID` and `TUNNEL_SERVICE_TOKEN_SECRET` in that shell through your
   secret store. Use the original private deploy key and the pinned known-hosts file.

   ```sh
   ssh -o 'ProxyCommand=cloudflared access ssh --hostname %h' \
     -o BatchMode=yes -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 \
     -o IdentitiesOnly=yes -o "UserKnownHostsFile=$PINNED_KNOWN_HOSTS" \
     -i "$DEPLOY_KEY_FILE" reach-deploy@ssh.reach-tuebingen.de previous
   ```

   The check should exit successfully with no prompt (the gate allows `previous`; a command
   such as `true` or `id` must fail with `ssh-gate: operation not allowed`). A client timeout or an Access login
   prompt must be resolved before the release. Test this even when a browser login works.
   [Cloudflared service-token issue](https://github.com/cloudflare/cloudflared/issues/1674)

### Release and recovery

1. Use Actions → **deploy** → Run workflow → branch `dev` → target `drill` for the
   isolated deploy and rollback check. Use `preview` to verify the Cloudflare preview and
   its report. Both use the selected ref and optional SHA.
2. After an approved release PR merges into `main`, open the production run summary.
   Verify the canonical frontend and `https://api.reach-tuebingen.de/api/health` serve the
   same full release SHA. Set `PREVIEW_API_BASE` after this check. Valhalla and OTP start
   when `/opt/reach/data/valhalla/valhalla_tiles.tar` and `/opt/reach/data/otp/graph.obj`,
   respectively, are present. The first data refresh and reference checks follow in S1.11.
3. On failure, review the run summary for the verified rollback SHA. If recovery is
   incomplete, use admin SSH to check the tunnel and app projects and the
   `/opt/reach/verified-release` marker. The app project's Compose spec is under
   `/opt/reach/releases/<sha>/compose.prod.yaml`. Keep that directory for the last verified
   SHA and keep the `reach_pgdata` volume and `/opt/reach/data`. Use Compose
   `config --quiet` when validating so interpolated credentials stay out of terminal logs.
4. To recover an interrupted release or republish a known-good Worker version that has
   aged out of Cloudflare retention, dispatch `deploy.yml` from `main` with
   `target=production` and the full SHA of the last verified S1.5-or-later release.
   If a first release fails, correct the root cause and re-run it. Reboot recovery, scheduled
   refresh and backups follow in S3.1 and S3.2.
   The listings job runs daily at 04:00 Europe/Berlin under the same `flock` (see Scheduled jobs
   below); a non-zero exit (3 = blocked, partial snapshot published) reaches the team through
   `FAILURE_WEBHOOK_URL` (notes N39).

### Pipeline on the server

The server has no repository checkout; stages run in the pipeline image of the active release,
which gets only `DATABASE_URL_PIPELINE` (never the superuser connection):

```sh
sha=$(cut -d' ' -f1 /opt/reach/verified-release)
REACH_RELEASE_SHA=$sha docker compose --project-name reach --env-file /opt/reach/.env \
  -f "/opt/reach/releases/$sha/compose.prod.yaml" --profile pipeline run --rm pipeline <stage>
```

The Makefile's Docker targets drive `compose.yaml` and refuse to run with
`REACH_ENVIRONMENT=production` (security review M9). For the first refresh, the VPS operator
runs the sequence below over admin SSH as `reach-deploy` (`sudo -iu reach-deploy`).
Keep the deployment idle for the duration of the refresh. The builders use the same pinned
images as the running release and write into staging directories. Only the routing services
are recreated. The pipeline uses the existing `pipeline_write` role and `publish` switches
`current` after result validation succeeds. The citywide input validation in the first
production run reached 5,862 MB peak RSS, so the sequence gives that stage a 7 GB container
limit using the existing Compose override.

Run this in Bash from a persistent server-side session with output redirected to a log. The
citywide routing computation can take several hours. Keep the UTC run ID printed at the start.
If the SSH session drops, check the one-off pipeline container and wait for any active stage to
finish. When `travel_times/manifest.json` reports `ok`, continue with `validate_results`,
the routing-service restarts, `publish`, and `cleanup` for that run ID. For an earlier
interruption, set `REACH_RUN_ID` to the original ID before rerunning the sequence. The pipeline
reuses completed stages when their inputs match.

```bash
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
flock -n 9

run_id=${REACH_RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)}
[[ $run_id =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
run_dir="$REACH_DATA_DIR/runs/$run_id"
printf 'Refresh run %s, release %s\n' "$run_id" "$REACH_RELEASE_SHA"
stage() {
  # Match the host owner's UID so the same files are writable by the operator and the pipeline.
  "${compose[@]}" run --rm --no-deps -T --interactive=false \
    --user "$(id -u):$(id -g)" pipeline "$@" --run-id "$run_id"
}
stage acquire
REACH_MEM_PIPELINE=7g stage validate
stage tiles check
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
"${compose[@]}" restart valhalla otp
"${compose[@]}" up -d --no-deps --wait valhalla otp
read -r verified_sha _ < "$root/verified-release"
[[ $verified_sha == "$REACH_RELEASE_SHA" ]]
stage publish
stage cleanup
```

**Bus times during a refresh.** The new OTP graph is served before `travel_times`, hours before
`publish` switches `current`. It covers only the new reference dates (± 1 day), while the API still
asks for those of the published run. When the dates have moved, OTP finds no trip until `publish`,
and `POST /api/place` (an open WG with a known point) answers with the walking time as the bus time.
The city map, the ranking and *Check* read stored times and are not affected. Start a refresh in the
evening, and do not deploy while it runs: the sequence stops before `publish` when the verified
release has changed.

If a run fails after the graph was replaced, the published data stays but the graph does not fit it.
Restore the previous graph before starting another run (the next run overwrites `graph.prev.obj`),
as `reach-deploy` (not yet tried on the server):

```bash
cd /opt/reach/data/otp
cp -p graph.prev.obj graph.obj
cp router-config.prev.json router-config.json
export REACH_DATA_DIR=/opt/reach/data
export REACH_RELEASE_SHA=$(cut -d' ' -f1 /opt/reach/verified-release)
docker compose --project-name reach --env-file /opt/reach/.env \
  -f "/opt/reach/releases/$REACH_RELEASE_SHA/compose.prod.yaml" --profile routing \
  up -d --no-deps --force-recreate --wait otp
```

Keep the manifests and both validation reports under
`/opt/reach/data/runs/<run_id>/`. Verify that the public `/api/meta` reports that run ID
and returns bounds, that `/api/programmes`, `/api/campus-sites` and
`/api/destination-types` return 200, and that a real fit and cell request succeed.
Open the live frontend and verify that it renders the map and fit results. Scheduling and
automated recovery remain part of S3.1 and S3.2.

The first production dataset required more than the default 1 GiB API container limit
when the API loaded the citywide model. Recreating only `api` on the same release with
`REACH_MEM_API=3g` restored service. Set that non-secret limit in the server's environment
for subsequent deployments. A one-off Compose override applies to the recreated container and
must be supplied again when a later deployment recreates it.

### Scheduled jobs (extension plan F4.9, with S3.1)

Four jobs run from systemd timers, in the pipeline image of the verified release and under
the same `/opt/reach/refresh.lock` as the refresh (a job that finds the lock held skips its run):

| Unit | When (Europe/Berlin) | What |
|---|---|---|
| `reach-sources` | 15 March and 15 September, 01:00 | `alma crawl`, `uni_buildings crawl`, `alma_courses crawl` once per semester, about a month before it starts (the timetable hardly changes): set `alma.semester` and `alma.reference_week` in `config/config.yaml` first; pages already on disk are reused. Run it by hand with `sudo systemctl start reach-sources.service` |
| `reach-refresh` | Sunday 03:00 | `refresh.sh`: the refresh sequence of "Pipeline on the server" (acquire OSM, GTFS and Zensus, validate, tiles, transit, travel times, result validation, `publish`, `cleanup`); `current` only switches after result validation passed, a failed run leaves the published data untouched (the OTP graph may need restoring, see "Bus times during a refresh") |
| `reach-places` | Friday 22:00 | `places.sh`: Google Maps place details of the latest run's destinations (N38, N40) into `data/places/`. The Sunday refresh publishes them; places already in the last snapshot are not asked again |
| `reach-listings` | daily 04:00 | WG-Gesucht crawl and publish, same steps as `make listings` (exit 3 = blocked, partial snapshot published) |

All scripts report failures through `FAILURE_WEBHOOK_URL`. They are installed by hand, like
`backend.sh` and `ssh-gate.sh`, and are not part of the deploy checksums:

```bash
sudo install -d -o reach-deploy -g reach-deploy /opt/reach/bin
sudo install -m 0755 -o reach-deploy -g reach-deploy infra/deploy/schedule/listings.sh infra/deploy/schedule/sources.sh infra/deploy/schedule/refresh.sh infra/deploy/schedule/places.sh /opt/reach/bin/
sudo install -m 0644 infra/deploy/schedule/reach-*.service infra/deploy/schedule/reach-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now reach-refresh.timer reach-sources.timer reach-places.timer reach-listings.timer
systemctl list-timers 'reach-*'
```

Logs: `journalctl -u reach-refresh.service`, `-u reach-sources.service`, `-u reach-places.service` and `-u reach-listings.service`.

- **Listings:** enable `reach-listings.timer` only after the permission request to SMP GmbH & Co.
  KG (appendix A of the extension plan, notes N20) has been sent.
- **Alma and buildings:** the crawls only fetch raw pages into `data/raw/`. The reviewed tables
  `config/campus_buildings.csv`, `config/programmes.csv` and `config/university_buildings.csv` are
  still rebuilt with `programmes build` and `uni_buildings build` and committed after review
  (notes N30, N31). Alma's `robots.txt` disallows crawlers other than Googlebot; the team crawls
  it politely anyway (N24).
- **Places:** `place_media.enabled` is on in `config.yaml` (12 Dec 2026, notes N43): the crawl runs
  on Friday night, the Sunday refresh loads the snapshots with `publish`, and the API serves the
  photos, ratings, opening hours and addresses. Google's terms forbid the scraping and the photos
  belong to the people who took them (N33, N38). Setting it to `false` stops the crawl, the
  publication and the API output at once.
- **Refresh:** the first production run took about 11 hours, so the other jobs skip their run while
  it holds the lock. Keep `refresh.sh` in sync with the runbook sequence above; it is S3.1 and is
  untested on the server until the timer is enabled once by Rico or Socke.

### LGL 3D map data on the server (architecture O28, notes N48)

After each production deploy `backend.sh activate` starts the `lgl3d` service in the background,
as the deploy user (`--user`, like the pipeline stages: the data folder is theirs). It skips
every step already done for the configured area and exits at once when all is done. It downloads LoD2, DGM1, DOM1, DTK10 and, ZIP by
ZIP, the DOP20 of the area in config `lgl3d` from opengeodata.lgl-bw.de into
`/opt/reach/data/raw/lgl/` (≈ 19 GB in total, the DOP20 ZIPs deleted after tiling, every SHA-256
kept in `raw/lgl/manifest.json`) and builds the tiles into `/opt/reach/data/lgl3d/` (≈ 4 GB). It
takes a few hours (measured on a laptop: terrain and buildings 17 min, DOM1 25 min, DOP20 ≈ 1 min
per ZIP, DTK10 and trees a few minutes; not measured on the VPS) and peaks at ≈ 2 GB. It is
resumable: a finished step leaves `lgl3d/.done/<step>`, a second run waits for none and exits
while one runs (lock file). The API serves the folder under `/api/lgl3d/` as it grows; the map
shows the LGL layers once `manifest.json` is there and stays the illustrated map until then.

```sh
# progress
docker ps --filter name=reach-lgl3d; ls /opt/reach/data/lgl3d/.done
docker logs --tail 20 "$(docker ps -q --filter name=reach-lgl3d | head -1)"
# start it by hand (same as the deploy does), or again after a failure
sha=$(cut -d' ' -f1 /opt/reach/verified-release)
REACH_RELEASE_SHA=$sha REACH_DATA_DIR=/opt/reach/data docker compose --project-name reach \
  --env-file /opt/reach/.env -f "/opt/reach/releases/$sha/compose.prod.yaml" \
  --profile pipeline run -d --rm --no-deps --user "$(id -u):$(id -g)" lgl3d
# rebuild from scratch: delete /opt/reach/data/lgl3d (keeps the downloads in raw/lgl)
```

An outage of the VPS (netcup maintenance or failure) takes the API offline. The Worker remains available and
the application shows that the API is unreachable.
