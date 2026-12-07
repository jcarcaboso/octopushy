# Running the control host

The control host runs PostgreSQL, the backend, and the frontend as one Compose project.
Agents run separately (see [`agent/`](../agent)). Any Linux host with Podman (through its
Docker-compatible API, or `podman compose`) or Docker Engine with the Compose plugin
works.

Only one backend server may run against a database. The server holds a PostgreSQL
advisory lock on a dedicated connection and refuses to start if another server owns
it. If that connection is lost, the server stops so the container can restart and
acquire ownership again. Do not use rolling updates with overlapping backends.

To run it in a Proxmox LXC container with Docker, created and updated by script, see
[`proxmox/`](proxmox/README.md).

## First start

```sh
cd deploy
cp .env.example .env                      # set POSTGRES_PASSWORD and OCTOPUSHY_AGENT_HOST
install -d -m 0700 secrets
head -c 32 /dev/urandom > secrets/kek     # the variable store's key-encryption key
chmod 0444 secrets/kek                    # readable inside the container; the directory stays private
sudo install -d -o 1654 -g 1654 -m 0700 backups   # scheduled backups, for the backend's user

just images dev                           # from the repository root: builds both images by hand
podman compose up -d                      # or: docker compose up -d
```

- `migrate` applies the database schema and exits; the backend starts after it.
- Scheduled backups go to `OCTOPUSHY_BACKUP_DIR`, `./backups` by default, mounted at
  `/var/lib/octopushy-backups` in the backend. The backend runs as uid 1654, so the directory
  must be its own: one Docker creates because it is missing belongs to root, and the web
  interface then reports it as not writable. With rootless Podman, uid 1654 in the container
  is another uid on the host: run `install -d -m 0700 backups && podman unshare chown 1654:1654 backups`
  instead. For a NAS share, mount it on the host, give a directory in it to that uid, and set
  `OCTOPUSHY_BACKUP_DIR` to it and `OCTOPUSHY_BACKUP_LABEL` to the name the web interface
  shows. Put an empty `.octopushy-backup-destination` file in that directory and set
  `OCTOPUSHY_BACKUP_REQUIRE_MARKER=true`: the backend then counts a directory without it, such
  as the mount point while the share is not mounted, as missing and writes nothing there.
  See [backups](../docs/backups.md).
- `COMPOSE_PROFILES=agent` in `.env` adds an internal agent (image `just images` builds
  too). Enroll it once with a token from the web interface:
  `OCTOPUSHY_ENROLLMENT_TOKEN='opy1.…' podman compose run --rm --no-deps -e OCTOPUSHY_ENROLLMENT_TOKEN agent agent enroll --server https://backend:8443 --name internal`.
  The agent starts as root and runs each attempt's tools as an unprivileged user of its own;
  `compose.yaml` gives it only the capabilities that takes (`CHOWN`, `DAC_OVERRIDE`, `FOWNER`,
  `KILL`, `SETUID`, `SETGID`) and `no-new-privileges`. See
  [the safety boundary](../docs/safety-boundary.md#tools-apart-from-the-agent-and-from-each-other).
- The web interface listens on `127.0.0.1:8081` by default. Put TLS in front of it
  before exposing it to the network (`OCTOPUSHY_UI_BIND`).
- Agents connect to port 8443 on `OCTOPUSHY_AGENT_HOST`. That name goes into the agent
  endpoint's certificate, so agents must use it.
- The API (port 8080) listens only on the default network, as `backend-api`; the agents
  network reaches port 8443 alone. The backend takes the client's address from
  `X-Forwarded-For` only from that network. To trust other sources instead, list
  networks or addresses in `Octopushy__TrustedProxies__0`, `__1` and so on.
- The backend writes a one-time setup code to its data volume; read it with
  `podman compose exec backend cat /var/lib/octopushy/setup-code` and enter it in the
  web interface to create the account.

## What to keep safe

- A [backup](../docs/backups.md) from the web interface or `octopushy-server backup`: the state that cannot be rebuilt,
  encrypted with a passphrase you choose. It restores into a new installation with any KEK, so it does not need the
  key below. Keep the passphrase apart from the file. It holds no run history, logs or artifacts.
  Scheduled backups in the default `./backups` sit on the same host and disk as the database,
  so they do not survive losing that host: copy them off it, or point `OCTOPUSHY_BACKUP_DIR` at
  a share on another machine.
- `secrets/kek`: without it, the values in the variable store, including the agent CA's
  key, and the guests' OpenTofu state cannot be read. Keep a copy apart from any database backup **and** from any copy
  of the `data` volume. Anyone holding the key plus the database can decrypt every stored
  secret and the agent CA key, and sign certificates that agents accept.
- The `data` volume holds the setup code, the Git mirror, artifacts, logs, and the
  session-signing key ring (`data-protection/`). Its secrets are encrypted with a key
  derived from `secrets/kek`, so the volume alone cannot forge a web session; with the
  KEK as well it can. A key the current KEK cannot open is logged as an error at start,
  left on disk, and replaced, which signs everyone out. The compose file keeps the key
  outside it with `Octopushy__Store__KeyFile`. Without that setting the server puts the key
  at `keys/kek` inside the data directory and logs a warning at every start; do not run a
  retained environment that way.
- If the agent CA entries (`system/agent-ca/key`, `system/agent-ca/certificate`) are missing
  or do not belong together in a database that already has agents or enrollment tokens, the
  server refuses to start rather than create a new CA, which would leave every enrolled
  agent untrusted. Restore the entries from a database backup.

## Run history retention

The backend prunes finished run history at startup and daily. Configure
`Octopushy__RunRetentionDays`, default `180`, and `Octopushy__RunRetentionKeep`,
default `50`, in the backend environment. A run must have started and finished
before the age cutoff and be outside the newest finished runs of its resource.
Unfinished and uncertain runs, runs referenced by a change or schedule, runs
with pending approvals, each resource's latest provision run and the latest one
that changed something, and the run for its current desired work are never
deleted.

Deletion includes steps, attempts, secret-release audit rows, logs and encrypted
artifacts. Secret-release evidence therefore lives only as long as its run.
Database rows commit before files are removed. Each pass also sweeps attempt
files with no database row, so a restart finishes interrupted file cleanup.

## Agent updates

An agent updated from **Agents** has `Octopushy__AgentUpdates__ComeBackMinutes`, default
`30`, to connect again on the new version once the step that restarts it is handed out.
See docs/worker-routing.md.

## Changes from the UI

When connecting a lab repository that names an external workflows repository,
finish setup on **Repository** by confirming the displayed workflows URL and
credential key. A changed pair shows **Waiting for trust** and is not fetched
until an operator confirms it. Existing work keeps the previously confirmed
source. The confirmation requires a signed-in browser session, not an automation
token. After upgrading, confirm the first pair again; migration does not trust
previous fetch history.

Repository-declared absolute paths and `file://` workflow sources are disabled
by default. `Octopushy__AllowLocalWorkflowSources=true` permits them when the
server deliberately needs local Git repositories. They still need confirmation.
Leave this disabled on servers that poll repositories you do not fully control.
The operator-configured lab repository and offline validator are not subject to
this repository-declared-source setting.

Forms commit to the lab repository only with `Octopushy__RepositoryEditor__PublishEnabled: "true"` in the backend's
environment, and a repository credential that can push: for GitHub, a deploy key with write access. Without either, the forms
open read-only. See [changes from the UI](../docs/changes-from-the-ui.md).

## Service icons

A service shows the built-in logo of its name with no setup. For logos of your own, uncomment the `icons` line under the
backend's `volumes` in `compose.yaml` and point it at a folder of them; its files come before the built-in ones. It is
mounted read-only. See [service icons](../docs/service-icons.md).

## Upgrading from 0.5.0

The releases after 0.5.0 add migrations after its `Initial`, so a 0.5.0 database is upgraded in place: `migrate` applies them.

## Starting again with a fresh database

Release 0.5.0 starts its database schema again from one migration. It cannot upgrade a
database created by an earlier release: `migrate` and the backend find the older migration
history, log that this release requires a fresh database, change nothing, and exit with a
non-zero status. Nothing in the old database is carried over, so before you start, write
down the store keys your lab repository references (the Proxmox tokens, any `shared/*`
values, and the workflows repository's credential when `octopushy.yaml` names one) and retire
the guests you want removed while the old release still runs.

Then, from `deploy/`:

1. Stop everything: `podman compose down` (or `docker compose down`).
2. Drop the database and the data that belongs to it, by removing the volumes:
   `podman volume rm octopushy_postgres octopushy_data`, and `octopushy_agent` too if the
   `agent` profile is in use. With your own PostgreSQL instead, run
   `DROP DATABASE octopushy;` and `CREATE DATABASE octopushy OWNER octopushy;`, and empty
   the backend's data directory. `secrets/kek` can stay: an empty database holds nothing
   it encrypted.
3. Set the new image tags in `.env` and start: `podman compose up -d`. `migrate` creates
   the schema on the empty database.
4. Run setup again: read the new setup code
   (`podman compose exec backend cat /var/lib/octopushy/setup-code`) and create the account.
5. Connect the lab repository again and re-enter its variables under **Variables**.
6. Re-enroll every agent. The agent CA is new, so an agent enrolled before cannot connect:
   remove its state directory (the `octopushy_agent` volume for the internal agent) and
   enroll it with a new token from **Agents**.
7. Trust each installation again when Octopushy asks for it.

## Updating

Before updating a retained installation, follow the
[matched database/key recovery checklist](../docs/recovery-rehearsal.md).
Quiesce writers and resolve the disposition of worker mutations; preserve a
matched database/data snapshot and separately escrowed original KEK. Rehearse
recovery in an isolated destination. A database dump alone does not include
artifact files, session keys, or worker journals.

Migrations are forward-only. An old binary cannot safely interpret a newer schema;
rollback requires a matched pre-upgrade backup and binary, not a schema downgrade or
regenerated KEK.

After those gates and explicit upgrade approval, build/pin the new images, set
`OCTOPUSHY_BACKEND_IMAGE` and `OCTOPUSHY_FRONTEND_IMAGE` in `.env`, and start the
selected Compose project. Its `migrate` service runs before the backend. Keep
automatic work/worker ingress isolated until post-upgrade checks and any
post-backup reconciliation are complete.

The synthetic recovery tests validate storage/service boundaries only. A
retained-installation restore, remote-worker reconnect, automated drain and the
supervisor with an upgrade journal remain future work.
