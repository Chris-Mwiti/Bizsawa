# PowerSync on Coolify — production runbook

The BizSawa API is already deployed as a Coolify resource. The mobile app also
needs a reachable PowerSync service. This runbook deploys PowerSync as a
separate Coolify **Docker Compose** resource, using the Coolify/Compose Postgres
as both the replication source and bucket-storage host.

Files:

- `backend/docker-compose.powersync.yml` — PowerSync + one-shot Postgres bootstrap.
- `backend/.env.powersync.prod.example` — environment template.
- `backend/powersync/Dockerfile` — builds the PowerSync image with the production configs baked in.
- `backend/scripts/Dockerfile.powersync-init` — builds the init image with the bootstrap SQL baked in.
- `backend/powersync/service.prod.yaml` — PowerSync service config (`kid: powersync-prod`).
- `backend/powersync/sync-config.yaml` — sync rules (role-scoped).
- `backend/scripts/powersync-init.sql` — creates the replication role, publication and storage DB.

## 0. Prerequisites

- A Postgres server you control (Coolify/Compose Postgres is fine). It must allow:
  - `wal_level=logical`
  - at least one replication slot and WAL sender
  - a superuser/owner connection for the one-shot bootstrap
- The API and PowerSync will share one HS256 key. Generate it once and use the
  same value in both places.
- A public HTTPS hostname for PowerSync (for example
  `sync-bizsawa.chrismwiti.me`). Devices connect to this URL directly.

## 1. Enable logical replication

Apply the committed override `backend/postgresql.powersync.conf` to the Coolify
Postgres container (as a mounted config override, or pass the equivalent
`-c key=value` arguments), then restart Postgres. The file enables logical
replication, sets a 4 GB cap on retained WAL for dead slots, and sizes memory
for a shared 6 GB box:

```ini
wal_level = logical
max_replication_slots = 10
max_wal_senders = 10
max_slot_wal_keep_size = 4GB
max_connections = 100
shared_buffers = 512MB
effective_cache_size = 1536MB
work_mem = 8MB
maintenance_work_mem = 128MB
listen_addresses = '*'
```

Equivalent command-line form:

```
postgres \
  -c wal_level=logical \
  -c max_replication_slots=10 \
  -c max_wal_senders=10 \
  -c max_slot_wal_keep_size=4GB \
  -c max_connections=100 \
  -c shared_buffers=512MB \
  -c effective_cache_size=1536MB \
  -c work_mem=8MB \
  -c maintenance_work_mem=128MB \
  -c listen_addresses='*'
```

Restart the database. Verify:

```sql
SHOW wal_level;              -- must be logical
SHOW max_replication_slots;  -- 10
SHOW max_wal_senders;        -- 10
SHOW max_slot_wal_keep_size; -- 4GB
```

This is a database restart. Schedule it; it is the only step that can briefly
interrupt the existing API.

### Coolify panel walkthrough (PowerSync resource)

The labels vary slightly by Coolify version, but the flow is:

1. **Collect the Postgres connection details.** Open your project's Postgres
   resource and copy the internal host/URL, port, database name and admin
   credentials. On the same server the internal host is usually the database
   container name (for example `postgresql-xxxx`), not `localhost`.
2. **Add the resource.** Project -> Production -> **+ Add Resource** ->
   **Docker Compose** (Git-based). Select the BizSawa repository and the
   deployment branch, **Base Directory** `/backend`, **Docker Compose File**
   `docker-compose.powersync.yml`. For a private repository, add the GitHub
   App/deploy key first.
3. **Environment Variables.** Open the resource's Environment Variables tab
   (bulk/developer edit if available) and paste the contents of
   `backend/.env.powersync.prod.example`. Fill in the Postgres host and admin
   credentials, the new replication password, the shared JWT key and the admin
   API token. For the internal Coolify Postgres keep
   `POWERSYNC_DATA_SSLMODE=disable` unless you enabled TLS. Save.
4. **Deploy.** Click **Deploy**. Open **Logs** for `powersync-init` and wait for
   it to exit successfully; it creates the role, publication and storage
   database. Then check that `powersync` is running and healthy.
5. **Domain.** In the resource's **Domains** tab (or the `powersync` service
   settings) add `sync-bizsawa.chrismwiti.me`, service `powersync`, container
   port `8080`, and enable HTTPS. Create the DNS A/AAAA record to the Coolify
   server first so Let's Encrypt can validate it. The `8080` is the **internal
   container port**; Coolify's proxy routes to it over the Compose network. Do
   not add a host `ports:` mapping for it.
6. **Smoke test.** `curl -fsS https://sync-bizsawa.chrismwiti.me/probes/liveness`.

### Network isolation

Keep Postgres off the public internet and put PowerSync on the same private
Docker network:

- **Simplest (Coolify's shared network):** open the PowerSync Compose resource
  -> **Network** / **Advanced** -> **Connect to Predefined Network** -> `coolify`
  (the network the Postgres container already uses), then redeploy. Do not
  publish a host port for Postgres. Only the `powersync` service should get a
  public HTTPS domain on port `8080`.
- **Stricter (dedicated network):**
  1. On the Coolify server: `docker network create bizsawa-private`
  2. Attach both the Postgres resource and the PowerSync Compose resource to
     `bizsawa-private` (Coolify Network/Advanced -> Connect to Predefined
     Network).
  3. Use the Postgres container name as `POWERSYNC_DB_HOST`.
  4. Keep `POWERSYNC_DATA_SSLMODE=disable` / `POWERSYNC_STORAGE_SSLMODE=disable`
     only because traffic stays on the private network; use `require` if the
     database is remote/TLS.

Verify both containers are on the same network:

```bash
docker network inspect coolify --format '{{range .Containers}}{{.Name}} {{end}}'
docker exec <powersync-container> getent hosts <postgres-container>
```

If the hostname does not resolve, the containers are not on the same network;
attach the PowerSync resource to the Postgres network (or use the Postgres
public endpoint with TLS). Block inbound `5432` at the host firewall/security
group so Postgres is never reachable from the internet.

If `powersync-init` exits with code 1, it could not read `/powersync-init.sql`.
The SQL and PowerSync configs are baked into the images built from
`backend/scripts/Dockerfile.powersync-init` and `backend/powersync/Dockerfile`.
Do not add repo-file bind mounts (`./scripts/...`, `./powersync/...`) back to the
compose file: Coolify runs `docker compose` inside a build container, and a
host-side bind mount to a path that is not on the host Docker daemon leaves the
container with an empty directory instead of the file. Rebase onto the commit
containing the Dockerfiles and redeploy.

If `powersync-init` exits with code 2, read its container logs (Coolify Logs ->
`powersync-init`, or `docker logs <container>`). A common cause is pasting the
whole Coolify internal URL into `POWERSYNC_DB_HOST`: it must be the **hostname
only**. Split `postgres://user:pass@host:5432/db` into:

```env
POWERSYNC_DB_HOST=host
POWERSYNC_DB_PORT=5432
POWERSYNC_DB_NAME=db
POWERSYNC_DB_ADMIN_USER=user
POWERSYNC_DB_ADMIN_PASSWORD=pass
```

If the deployment fails with `Bind for 0.0.0.0:8080 failed: port is already
allocated`, the Compose file is publishing a host port. PowerSync does not need
one: Coolify's proxy routes the domain to the container on port `8080`. Remove
`ports:` from the `powersync` service and keep only `expose: ["8080"]`, then
redeploy. For an immediate workaround before merging that change, set
`POWERSYNC_HOST_PORT` to a free port (for example `18080`) in the Coolify
environment. To see what currently holds `8080`, run `ss -ltnp | grep :8080` or
`docker ps --format '{{.Names}} {{.Ports}}' | grep 8080`.

If it cannot resolve the hostname, attach the Compose resource to the same
Docker network as the Postgres container in Coolify, or use the Postgres public
endpoint with TLS.

`listen_addresses = '*'` exposes Postgres on the container's interfaces. Keep
it on the private Docker network (or restrict with firewall rules) and use
strong passwords; do not expose port 5432 publicly. Monitor
`pg_replication_slots` and disk usage: a stopped PowerSync instance can retain
up to 4 GB of WAL before the slot is invalidated.

If the provider does not allow `wal_level=logical`, use a managed Postgres that
does or a dedicated Postgres for PowerSync. PowerSync cannot work without it.

## 2. Generate secrets

```bash
# API <-> PowerSync shared HS256 key (base64url, no padding)
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='

# PowerSync admin API token
openssl rand -hex 32

# Replication role password
openssl rand -hex 24
```

Keep the JWT key out of git. The API and PowerSync must use the **same** value.

## 3. Deploy the PowerSync Compose resource

1. In Coolify, create a new resource from `backend/docker-compose.powersync.yml`
   (same repository/branch you deploy for production).
2. Copy `backend/.env.powersync.prod.example` into the resource environment and
   fill it in:
   - `POWERSYNC_DB_HOST` / port / name: the Coolify Postgres endpoint.
   - `POWERSYNC_DB_ADMIN_USER` / password: superuser/owner used only by the
     bootstrap.
   - `POWERSYNC_DB_USER=powersync_role` and its password: read-only replication
     role created by the bootstrap.
   - `POWERSYNC_STORAGE_HOST`: normally the same Postgres host.
   - `POWERSYNC_STORAGE_USER` / password: an account with full access to the
     `powersync_storage` database (the admin user works on Compose/Coolify).
   - `POWERSYNC_JWT_SIGNING_KEY`: the shared key from step 2.
   - `POWERSYNC_API_TOKEN`: the admin token from step 2.
   - `POWERSYNC_IMAGE_TAG=1.28.3` (Docker build arg for the PowerSync image; pin
     it and do not use `latest`).
3. Add a Coolify domain for the `powersync` service on container port `8080`
   and enable HTTPS. Set the API's `POWERSYNC_URL` to that `https://` URL.
4. If the database hostname is only resolvable on an internal Docker network,
   attach this Compose resource to the Postgres network in Coolify (Network
   tab) and use the Postgres container/service name as `POWERSYNC_DB_HOST`.
5. Deploy. `powersync-init` runs once per deploy and must exit successfully
   before `powersync` starts. Check its logs for:

   ```
   wal_level = logical
   powersync | powersync_role | t | t
   powersync_storage
   ```

   The bootstrap is idempotent; it refreshes the replication role password and
   only creates the publication/database when missing.

## 4. Configure the API resource

Add/update these variables on the **API** Coolify resource, then redeploy it:

```env
POWERSYNC_URL=https://sync-bizsawa.chrismwiti.me
POWERSYNC_JWT_SIGNING_KEY=<same base64url key as PS_JWT_SIGNING_KEY>
POWERSYNC_JWT_KEY_ID=powersync-prod
POWERSYNC_JWT_ISSUER=bizsawa
POWERSYNC_JWT_AUDIENCE=powersync
POWERSYNC_JWT_TTL=15m

# Minimum-version gate (public GET /api/v1/app-config)
APP_MIN_SUPPORTED_VERSION=1.4.0
APP_LATEST_VERSION=1.4.0
APP_STORE_URL=https://play.google.com/store/apps/details?id=com.bizsawa.mobile
APP_UPDATE_MESSAGE=Please update BizSawa to continue.
```

`POWERSYNC_JWT_KEY_ID` must be `powersync-prod`; the default `powersync-dev`
only matches the development service config. Do not reuse development keys.

## 5. Verify before releasing the app

```bash
# PowerSync process is up
curl -fsS https://sync-bizsawa.chrismwiti.me/probes/liveness

# API is serving the public client policy
curl -fsS https://api.bizsawa.chrismwiti.me/api/v1/app-config

# Token endpoint (replace with a real user access token)
curl -fsS -X POST https://api.bizsawa.chrismwiti.me/api/v1/powersync/token \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "X-Business-ID: $BUSINESS_ID"
```

The token response must contain a reachable `powersync_url` and a JWT whose
payload includes `business_id` and `role`.

Database checks:

```sql
SHOW wal_level;
SELECT pubname, puballtables FROM pg_publication WHERE pubname = 'powersync';
SELECT rolname, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = 'powersync_role';
SELECT datname FROM pg_database WHERE datname = 'powersync_storage';
```

## 6. Mobile release / forcing the old app out

`mobile/app.json` is bumped to `1.4.0` / Android `versionCode 5` for the
PowerSync build.

- New builds include the version gate (`mobile/components/VersionGate.tsx`) and
  will block themselves once `APP_MIN_SUPPORTED_VERSION` is above their version.
- The existing Watermelon build does **not** contain the gate, so it cannot be
  blocked by `/app-config`. Make the 1.4.0 store release mandatory (Play Store
  staged rollout / update requirement) and communicate it to users.
- The backend now rejects `payment_commands` uploads. The old app creates those
  locally for offline M-Pesa, so old-app offline payments will fail after the
  API deploy. Release 1.4.0 at the same time; do not leave a long gap.
- Optional extra: publish a separate OTA hotfix from `main` to the 1.3.0
  runtime that only adds a blocking update screen. That is a separate branch and
  cannot guarantee delivery (users may choose “Later”), so the store update
  remains the reliable force.

## 7. Operations and rollback

- Back up `powersync_storage` together with the main database; it holds sync
  bucket state.
- Keep one PowerSync replica. It can be restarted safely; clients reconnect and
  re-sync.
- JWT rotation: update `POWERSYNC_JWT_SIGNING_KEY` / `PS_JWT_SIGNING_KEY` on both
  services, restart both. Existing tokens expire within `POWERSYNC_JWT_TTL`.
- Rollback: use Coolify's previous API deployment. PowerSync can stay running;
  if the API is rolled back to a build without PowerSync routes, the new app
  cannot sync. Do not roll back the API after 1.4.0 ships without a mobile
  rollback plan.
- Never set `POWERSYNC_IMAGE_TAG=latest` or reuse the dev JWT key in production.
