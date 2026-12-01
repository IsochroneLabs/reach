# Deployment — reach

> **Status:** v1.2 draft (30 Nov 2026). How code reaches users: environments, workflows, secrets,
> required checks and the server runbook. Architecture: [`architecture.md`](architecture.md) §11.
> Cloudflare product checked in S0.5 (Workers static assets); server and access settled on
> 23 Nov 2026 (architecture O18–O21): team home server, Cloudflare Tunnel, own domain.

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
| Production | Cloudflare Worker `reach` at `reach-tuebingen.de` (fallback `reach.<subdomain>.workers.dev`) | Debian ProDesk at `api.reach-tuebingen.de` through the Cloudflare Tunnel (O18–O19) | weekly refresh on the server (S3.1) |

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
| `db-contract` | `pytest -m db` against a disposable `imresamu/postgis:18-3.6` service container |
| `web` | `npm ci`, `npm run lint`, `npm run build`, Playwright (Chromium desktop + mobile) with API fixtures; report uploaded on failure |
| `docker-build (api)`, `docker-build (pipeline)` | build the images without push (GitHub Actions cache) |
| `preview` | builds the web app and runs `wrangler preview --name pr-<number>` (PR) or `--name dev` (push to `dev`); checks that the URL serves this SHA; URL in the run summary and as deployment URL. Skipped for fork PRs and inside `deploy.yml`; **passes with a warning while `CLOUDFLARE_API_TOKEN` is missing** in the environment `preview` |

### `deploy.yml`

A release PR merge triggers `deploy.yml` through a push to `main`. Manual dispatch accepts an
optional full `sha` (default: selected branch head) and the targets below. The workflow serializes
deploys with `concurrency: deploy` and every job declares its permissions.

| Target | Flow |
|---|---|
| `production` | Runs from `main` with a SHA reachable from `main`. CI checks the SHA and publishes both GHCR images with its full SHA. The production job builds the frontend, checks SSH and stages the Compose spec, config and images. It deploys the Worker, runs migrations through the release pipeline image, then starts the release API. Playwright checks the canonical frontend and build SHA. The public API must return the same `build_sha` and allow the canonical frontend origin. |
| `preview` (default) | Runs CI, deploys the Cloudflare Preview `deploy-test` with `PREVIEW_API_BASE`, runs Playwright and reports the result. |
| `drill` | Runs CI and uses a disposable Compose project and a loopback web server on the runner. It deploys a healthy release, deliberately fails the next release's frontend SHA check, then verifies both components were restored and a PostGIS row survived. The drill uses no Cloudflare, GHCR or ProDesk credentials. |

The server records the last verified SHA and its Cloudflare Worker version in
`/opt/reach/verified-release` after both components pass. On deployment or smoke failure, the
workflow attempts both recoveries and checks the restored pair. It activates the saved Compose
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
   `reach`. Record its connector token in the ProDesk's `CLOUDFLARE_TUNNEL_TOKEN`.
6. Under the tunnel's published application routes, add
   `api.reach-tuebingen.de` → `http://api:8000` and
   `ssh.reach-tuebingen.de` → `ssh://host.docker.internal:22`. Use the tunnel's Docker
   host-gateway address for SSH. The public API route serves the application.
7. In Access → Service credentials, create the `github-deploy` service token. In
   Access → Applications, create a self-hosted application for `ssh.reach-tuebingen.de`.
   Add a **Service Auth** policy whose Include rule is the `github-deploy` token. Put the
   client ID and secret in the GitHub `production` environment. Socke uses LAN SSH for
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
| `DEPLOY_KNOWN_HOSTS` | secret | `ssh.reach-tuebingen.de ssh-ed25519 <public-key>`, obtained on the Debian host over LAN | S1.5 |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | secrets | Client ID and secret of the `github-deploy` Access service token | S1.5 |

**`preview`** — Deployment branches: *No restriction* (PR branches and `dev` deploy previews).

| Name | Kind | Purpose | Needed from |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | `wrangler preview` in `ci.yml` and preview dispatches | S0.5 |
| `CLOUDFLARE_ACCOUNT_ID` | variable | target account | S0.5 |
| `PREVIEW_API_BASE` | variable | Set to `https://api.reach-tuebingen.de/api` after the first production deploy (O21) | S1.5 |
| `TEAM_WEBHOOK_URL` | secret | failure message of preview dispatches | optional |

Risk: a secret in `preview` is usable by workflows on any branch of this repository, and the
Cloudflare token can also deploy production. Anyone with write access could misuse it; fork PRs
cannot. Accepted for a three-person team (notes N12); required reviewers on `preview` would stop
every PR preview.

**Repository settings:** Actions → General → Workflow permissions: *Read repository contents*
(jobs ask for more themselves). GHCR: the first `images` run creates the packages `reach-api` and
`reach-pipeline` in the organisation; the organisation must allow members/Actions to create
packages. Public packages are pullable anonymously. For private packages, the ProDesk deploy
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

## ProDesk runbook

### One-time preparation by Socke

1. Confirm Docker and Compose start on boot and `reach-deploy` can run
   `docker info` over LAN SSH. Keep SSH key authentication enabled and router port
   forwarding off. The deploy account's SSH key grants Docker access on the ProDesk.
   Confirm Debian's SSH service accepts connections from Docker's host-gateway address on
   port 22. Use the existing LAN access for setup and break-glass administration.
2. On Debian, run the commands below as the LAN administrator. Record the Ed25519 host
   key fingerprint and use the exact second line as the GitHub secret `DEPLOY_KNOWN_HOSTS`.

   ```sh
   sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   sudo awk '{print "ssh.reach-tuebingen.de", $1, $2}' /etc/ssh/ssh_host_ed25519_key.pub
   sudo install -d -m 0750 -o reach-deploy -g "$(id -gn reach-deploy)" /opt/reach /opt/reach/tunnel
   ```

3. After the S1.5 PR merges, use its full merge SHA as `S15_SHA` to copy the tunnel's
   Compose spec over LAN. Use LAN DNS or the ProDesk address as `PRODESK_LAN`.

   ```sh
   git show "$S15_SHA:compose.prod.yaml" |
     ssh "reach-deploy@$PRODESK_LAN" 'umask 077; cat > /opt/reach/tunnel/compose.prod.yaml'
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
   Update its Compose spec and rotate its token from LAN.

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
     -i "$DEPLOY_KEY_FILE" reach-deploy@ssh.reach-tuebingen.de true
   ```

   The check should exit successfully with no prompt. A client timeout or an Access login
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
   incomplete, use LAN SSH to check the tunnel and app projects and the
   `/opt/reach/verified-release` marker. The app project's Compose spec is under
   `/opt/reach/releases/<sha>/compose.prod.yaml`. Keep that directory for the last verified
   SHA and keep the `reach_pgdata` volume and `/opt/reach/data`. Use Compose
   `config --quiet` when validating so interpolated credentials stay out of terminal logs.
4. To recover an interrupted release or republish a known-good Worker version that has
   aged out of Cloudflare retention, dispatch `deploy.yml` from `main` with
   `target=production` and the full SHA of the last verified S1.5-or-later release.
   If a first release fails, correct the root cause and re-run it. Reboot recovery, scheduled
   refresh and backups follow in S3.1 and S3.2.
   With the scheduled refresh, the listings job `make listings` runs daily at night (03:30
   Europe/Berlin, few other visitors on the site) under the same `flock`; a non-zero exit
   (3 = blocked, partial snapshot published) reaches the team through `FAILURE_WEBHOOK_URL`
   (notes N39).

A power or internet outage takes the ProDesk offline. The Worker remains available and
the application shows that the API is unreachable.
