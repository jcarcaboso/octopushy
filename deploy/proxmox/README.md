# Octopushy on a Proxmox LXC container

`install.sh` runs on a Proxmox VE host. It creates a Debian 13 LXC container, installs
Docker in it, and starts the [Compose project](../compose.yaml) (PostgreSQL, the
backend, the frontend, and an internal agent) from the images that
[`.github/workflows/images.yml`](../../.github/workflows/images.yml) publishes to
[Docker Hub](https://hub.docker.com/r/skorcius/octopushy). `octopushy-update` moves it to another version later, with a container
snapshot to roll back to.

An LXC container shares the Proxmox host's kernel but has its own file system, network
address, and processes. It is lighter than a VM, and Proxmox can snapshot and back it up
like one. The container is *unprivileged* (root inside is an ordinary user on the host)
and has `nesting` and `keyctl` turned on, which Docker needs.

## Before you start

- **Published images.** The workflow publishes the three images to the public repository
  `docker.io/skorcius/octopushy`, told apart by tag: `backend-…`, `frontend-…`, and
  `agent-…`, followed by `<version>` for every `v<version>` tag, without SHA or `latest` aliases. A push
  to `main` publishes nothing; a run of the workflow started by hand from a branch publishes `<branch>` and `sha-<commit>`.
  It needs the GitHub repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. The container pulls without
  credentials. Docker Hub limits anonymous pulls per address; if a pull stops with
  `toomanyrequests`, run `docker login` in the container.
- **Snapshot-capable storage** for the container: ZFS (`local-zfs`), LVM-thin
  (`local-lvm`), Ceph RBD, or Btrfs. A plain directory works, but then updates cannot
  roll back by themselves.
- **An address plan.** Agents connect to the container on port 8443 by the name or
  address you give as the agent host; it goes into the agent endpoint's certificate, so
  pick one that will not change: a static address, or a DNS name for it.

## Install

As root on the Proxmox host:

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/jcarcaboso/octopushy/main/deploy/proxmox/install.sh)"
```

It asks for each setting, shows a summary, and asks again before it creates anything.
Each setting can be preset in the environment, which also lets it run unattended:

| Variable | Default | |
|---|---|---|
| `OCTOPUSHY_VERSION` | `0.14.1` | A release, or `main` or `sha-<commit>` once the workflow was run by hand from that branch |
| `CTID` | next free ID | |
| `CT_HOSTNAME` | `octopushy` | |
| `CT_STORAGE` | first storage for containers | Holds the root disk and the key volume |
| `CT_TEMPLATE_STORAGE` | first storage for templates | Where the Debian 13 template is downloaded |
| `CT_BRIDGE` / `CT_VLAN` | `vmbr0` / `none` | |
| `CT_IP` / `CT_GATEWAY` | `dhcp` / host's gateway | `10.1.0.50/24` for a static address |
| `OCTOPUSHY_AGENT_HOST` | the static address, else the host name | |
| `CT_CORES` / `CT_MEMORY` / `CT_DISK` | `2` / `4096` MiB / `32` GiB | |
| `CT_SSH_KEY` | `none` | A public key file, to SSH in as root |
| `OCTOPUSHY_BACKUP_STORAGE` | `none` | A Proxmox storage for scheduled backups, see [Backups to a NAS](#backups-to-a-nas) |
| `OCTOPUSHY_BACKUP_NFS` | `none` | Or an NFS export, `server:/path`, added as storage `octopushy-backups` (or `OCTOPUSHY_BACKUP_STORAGE`) |
| `OCTOPUSHY_BACKUP_LABEL` | the share | The destination the web interface shows; not asked |
| `OCTOPUSHY_YES` | | `1` takes the defaults without asking |

```sh
CT_IP=10.1.0.50/24 CT_GATEWAY=10.1.0.1 OCTOPUSHY_AGENT_HOST=octopushy.home.arpa OCTOPUSHY_YES=1 \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/jcarcaboso/octopushy/main/deploy/proxmox/install.sh)"
```

From a checkout on the host, `bash deploy/proxmox/install.sh` uses the checkout's files
instead of downloading them.

### What it creates

- Container `CTID`, started at boot, tagged `octopushy`.
- `/opt/octopushy/compose.yaml` and `.env` (a random PostgreSQL password, the agent host,
  the image tags) in the container.
- The variable store's key at `/etc/octopushy/secrets/kek`, on its own 1 GiB volume
  (`mp0`) marked `backup=0`, so a vzdump backup never holds the key next to the database
  it decrypts.
- The internal agent (Compose profile `agent`), waiting for its enrollment. See below.
- `octopushy-compose` in the container: `docker compose` for the project from any
  directory, and `octopushy-agent-enroll` to enroll the internal agent.
- `/opt/octopushy/backups` in the container, for scheduled backups, unless a share takes them
  ([Backups to a NAS](#backups-to-a-nas)).
- `/usr/local/sbin/octopushy-update` and `/usr/local/sbin/octopushy-backup-share` on the
  Proxmox host.

## First steps

1. Read the setup code and create the account at `http://<container address>:8081`:

   ```sh
   pct exec <ctid> -- octopushy-compose exec backend cat /var/lib/octopushy/setup-code
   ```

2. Copy the key somewhere safe, away from any backup. Without it the stored secrets and
   the agent CA cannot be read; with it and a database copy, anyone can read them.

   ```sh
   pct exec <ctid> -- base64 /etc/octopushy/secrets/kek
   ```

3. Enroll the internal agent: under **Agents**, create an enrollment token, then

   ```sh
   pct exec <ctid> -- octopushy-agent-enroll 'opy1.…'
   ```

   It shows up under **Agents** a few seconds later.

4. Put HTTPS in front of the web interface (below), then continue with the
   [first-start steps](../../README.md#development): point Octopushy at your lab
   repository and set the variables its definitions reference, such as the Proxmox API
   tokens.

## The internal agent

The agent runs the work: OpenTofu plans and applies, and the Proxmox API checks. The
internal one runs in the same container as the server, so you can start without another
machine. It needs network access to your Proxmox hosts' API (port 8006) and to the
OpenTofu registry for providers. OpenTofu state needs no setup: the backend keeps it in
its database and hands it to the agent over their private channel, so `octopushy-update`
keeps it and its database dump covers it. Restoring that dump needs the key above.

It runs OpenTofu and Ansible directly (`--tool-runtime local`) inside its own Docker
container. The agent starts as root there and runs each attempt's tools as an unprivileged
user of its own, so attempts run side by side and none reaches the agent's key or another
attempt's credentials; the container keeps only the six capabilities that takes
(see [the safety boundary](../../docs/safety-boundary.md#tools-apart-from-the-agent-and-from-each-other)).
An agent volume from an earlier release is taken over by root when the new agent starts; to
go back to an older agent image after that, run
`pct exec <ctid> -- sh -c 'octopushy-compose run --rm --no-deps --entrypoint chown agent -R 10001:10001 /var/lib/octopushy-agent'` first. Ansible needs a route to the guests it configures,
and the `tmpfs` on `/tmp` that `compose.yaml` gives it. It shares only a private network with the backend, so it cannot
reach PostgreSQL, and it gets neither the key nor the database password. The state it
works on is decrypted for one attempt of the guest it was assigned. It still runs
on the same machine as the server. Once you manage more than this lab, or want a
stronger boundary, add agents on their own VMs, enrolled by hand with a token from
**Agents**, and give the internal agent's labels only to what should run here.

To enroll it again, for example under another name, remove it under **Agents** and run
`pct exec <ctid> -- sh -c 'octopushy-compose rm -sf agent && docker volume rm octopushy_agent'`
before enrolling with a new token (`OCTOPUSHY_AGENT_NAME=<name>` picks the name).

## HTTPS

The web interface is plain HTTP on port 8081. Put a TLS proxy in front of it; the
frontend trusts `X-Forwarded-Proto` from private addresses, so session cookies become
secure once the proxy sets it. Without a proxy the web interface and the
[operator CLI](../../docs/operator-access.md#plain-http) still work
over plain HTTP, but passwords, session cookies and tokens are then readable by anyone on
the network path. With Traefik's file provider:

```yaml
http:
  routers:
    octopushy:
      rule: Host(`octopushy.example.com`)
      entryPoints: [websecure]
      service: octopushy
      tls:
        certResolver: letsencrypt # your resolver
  services:
    octopushy:
      loadBalancer:
        servers:
          - url: http://10.1.0.50:8081
```

**Leave port 8443 out of the proxy.** Agents use gRPC with Octopushy's own certificates
and authenticate with client certificates, so TLS must end at the backend. Let the agent
host name resolve to the container itself. If agents can only reach the proxy, use a TCP
router with `tls.passthrough: true` on its own entry point or host name.

## Snippet uploads, for guests' host keys

A guest Octopushy creates can get an SSH host key of Octopushy's, delivered in a cloud-init
snippet, so nobody reads a key off its console. The Proxmox API cannot upload a snippet, so each
host needs a one-time setup, once Octopushy is on a release that ships
[`snippets.sh`](snippets.sh). On the installation's page, **Create upload key**, then run the
command it shows as root on each host, for example in the host's shell in the Proxmox web
interface. It has this form:

```sh
OCTOPUSHY_SNIPPETS_KEY='ssh-ed25519 AAAA… octopushy-snippets@home/pve01' \
  OCTOPUSHY_SNIPPETS_USER='octopushy-snippets' OCTOPUSHY_SNIPPETS_DATASTORE='local' \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/jcarcaboso/octopushy/v<version>/deploy/proxmox/snippets.sh)"
```

It changes, and prints:

| | What |
|---|---|
| Datastore | `snippets` added to the content of `local` (`OCTOPUSHY_SNIPPETS_DATASTORE` picks another directory datastore), and its `snippets` directory made writable by the account's group, mode 2770 |
| Account | `octopushy-snippets` (`OCTOPUSHY_SNIPPETS_USER`), a system user with no password and no shell |
| Chroot | `/var/lib/octopushy-snippets`, holding only the snippets directory at its own path, through a bind mount kept by a systemd mount unit |
| sshd | `/etc/ssh/sshd_config.d/00-octopushy-snippets.conf`: one `Match User` block allowing only that key, only SFTP, only in the chroot, files created mode 0600, no forwarding or TTY. The key is in `/etc/ssh/octopushy-snippets/authorized_keys`, marked `restrict` |

Before it changes anything, it refuses:
- root, or an account or group that exists and that it did not create;
- an `sshd_config` that does not start with `Include /etc/ssh/sshd_config.d/*.conf`;
- a configuration `sshd -t` already rejects;
- a drop-in of its name that it did not write, or one that sorts before it;
- any other sshd file that mentions the account.

Its block sorts first and names only that account, so sshd applies it to every connection of that
account and to no one else, and it lets the account in with its key alone: no CA certificate,
key or principals command, password, host-based, GSSAPI or Kerberos login, even where the host
allows them. sshd's files are copied first, with their modes, checked with `sshd -t` and reloaded,
or put back byte for byte if anything fails, for setup and `--remove` alike. It refuses a link
at any path it writes or backs up. `--remove` also refuses while the account has a process, such
as an open SFTP session, while any process uses the chroot, or while the chroot holds something
it did not make. It locks and expires the account and deletes its key first, and removes the
block last, so if any step fails part way, the account still cannot log in. It gives root the
snippets it keeps before freeing the account's UID. Then it prints the host's own SSH host key. Store that line in **Variables** as a **plain** value,
under the key the installation's `snippets.hosts.<host>.hostKey` names; uploads connect to that
key and nothing else. Running the script again changes nothing.

Then list the host in the lab repository's `installation.yaml`:

```yaml
snippets:
  hosts:
    pve01:
      hostKey: { store: proxmox/pve01/ssh-host-key }   # the plain value the script printed
```

From then on a guest on that host whose workflow's machine stage has `hostKey: managed`, and that
names no `access.hostKey`, gets Octopushy's host key, generated for it and pinned by Octopushy. Its
private half reaches only the guest's provision plans, and a new machine for the guest gets a new
key. Dropping `access.hostKey` from a guest that already exists moves its user data to a snippet,
which replaces the VM, under its `policy.destructive`.

To undo it on a host:

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/jcarcaboso/octopushy/v<version>/deploy/proxmox/snippets.sh)" -- --remove
```

That removes the account, chroot, mount unit, sshd block and key, gives the snippets directory
back to root, and leaves the datastore's content and any snippets as they are. To stop offering
snippets as well, run `pvesm set local --content` with the list it had before.

Agents that provision those guests then need to reach each host's sshd, port 22 unless
`snippets.hosts.<host>.port` says otherwise, as well as its API.
[Host key trust](../../docs/guest-configuration.md#host-key-trust) has the rest, including who can
read a guest's private host key.

## Backups to a NAS

The backend writes its scheduled backups, encrypted `.opyb` files (see
[backups](../../docs/backups.md)), to `/opt/octopushy/backups` in the container by default.
That is the disk the database is on, so a lost disk or host takes both. Put them on a NAS
instead. A NAS or cloud store with an S3 API needs none of the steps below: set the bucket
in the web interface, as [backups](../../docs/backups.md#to-an-s3-bucket) says.

The container is unprivileged, and the kernel refuses an NFS mount inside it. So the Proxmox
host mounts the share, as a Proxmox storage, and passes one directory of it into the container:

| Where | What |
|---|---|
| Proxmox host | The storage, mounted at `/mnt/pve/<storage>`, and in it the directory `octopushy-ct<ctid>`, owned by uid and gid 101654, mode 0700, holding the marker file `.octopushy-backup-destination` |
| Container configuration | `lxc.mount.entry: /mnt/pve/<storage>/octopushy-ct<ctid> srv/octopushy-backups none bind,optional,create=dir 0 0` in `/etc/pve/lxc/<ctid>.conf` |
| Container | The directory at `/srv/octopushy-backups`. `.env` sets `OCTOPUSHY_BACKUP_DIR` to it, `OCTOPUSHY_BACKUP_LABEL`, and `OCTOPUSHY_BACKUP_REQUIRE_MARKER=true` |
| Backend | The directory at `/var/lib/octopushy-backups`. It writes only its own `octopushy-<installation>-<time>.opyb` files there, mode 0600, and deletes only its own old ones |

Why 101654: the backend runs as uid 1654 (the image's `app` user), and uid N in an
unprivileged container is uid 100000 + N on the host. A container with its own `lxc.idmap` gets
the uid that maps to 1654; the script prints it.

### The mount and the marker

The share reaches the container through a raw LXC mount entry rather than a Proxmox mount
point (`mpN`), for two reasons:

- **Snapshots keep working.** Proxmox decides whether a container can be snapshotted, and what
  vzdump backs up, from its root disk and `mpN` volumes alone, and a host directory as `mpN`
  rules snapshots out. A raw entry is not one of those, so `octopushy-update` still snapshots
  the container, and vzdump leaves the share out of its backups.
- **The container starts without the share.** `optional` makes LXC skip the mount when it
  fails, for example when the NAS is down at boot, instead of refusing to start the container
  and with it all of Octopushy.

LXC mounts the entry when the container starts. If the share was not there then, the container
has an empty `/srv/octopushy-backups` of its own instead. The marker keeps backups out of it:
with `OCTOPUSHY_BACKUP_REQUIRE_MARKER=true`, the backend counts a backup directory without
`.octopushy-backup-destination` as missing and writes nothing. Octopushy runs normally meanwhile,
and the web interface shows the destination as missing. Once the NAS is back, the container
has to restart to mount it: `octopushy-backup-share <ctid> --check` finds that out and offers
the restart.

A rollback to a snapshot taken before the share was set up removes the entry too, since the
snapshot holds the container's configuration of the time. Run the script again afterwards.

### The NAS export

- NFSv3 or NFSv4, with the default `sec=sys`: the host sends numeric uids, and the NAS
  checks them against the directory's owner. An NFSv4 server that maps owners by name may
  refuse to give the directory to a uid it has no name for; then create it on the NAS, as for
  root squash below.
- Read and write for the Proxmox host's address.
- The export's top directory must let other users through (`o+x`, as `0755` or `0777` do):
  LXC looks up the share as the container's root, uid 100000 on the host.
- `octopushy-ct<ctid>` must end up writable by uid 101654. One of:
  - **No root squash** for the host (`no_root_squash` in `/etc/exports`, "No mapping" on
    Synology, maproot `root` on TrueNAS). The script then creates the directory and gives it
    to 101654 itself.
  - **Root squash.** The script creates the directory as uid 101654, so this works when the
    export's top directory lets that uid create it (`0777`, for example). Otherwise create
    `octopushy-ct<ctid>` on the NAS yourself, owned by uid 101654 and gid 101654, mode 0700,
    then run the script.
  - **All squash** to that uid (`all_squash,anonuid=101654,anongid=101654`), on an export
    kept for these backups.

On a Linux NAS, for example:

```
/srv/export/octopushy  10.1.0.10(rw,sync,no_subtree_check,no_root_squash)
```

The script writes and deletes a test file as uid 101654 before it changes the container. If
that fails, it stops, leaves the container as it was, removes the directory if it made it and
it is still empty, and prints these choices again.

### Setting it up

At install time, set `OCTOPUSHY_BACKUP_NFS` or `OCTOPUSHY_BACKUP_STORAGE` (see the table above).
Later, or to change it, on the Proxmox host:

```sh
octopushy-backup-share <ctid> --nfs nas.home.arpa:/volume1/octopushy   # an export
octopushy-backup-share <ctid> --storage nas                            # a storage added under Datacenter > Storage
octopushy-backup-share <ctid> --check                                  # check it, and remount it if needed
octopushy-backup-share <ctid> --remove                                 # back to /opt/octopushy/backups
```

`--nfs` reuses the NFS storage that already mounts that export, or adds one named
`octopushy-backups` (`--storage <id>` names it). It adds it with content `backup` alone: Proxmox
then offers it to vzdump, in its own `dump/` directory, and never puts disks, templates or ISOs
on it. The script never changes a storage that exists. When the export needs mount options,
such as an NFS version, add the storage under **Datacenter > Storage** with them, and use
`--storage`. `--storage` takes an NFS, CIFS, CephFS or directory storage.

`--label` sets the destination the web interface shows; by default it is the export and
directory, such as `nfs nas.home.arpa:/volume1/octopushy/octopushy-ct105`.

It shows what it will do and asks first (`--yes` does not ask), then:

1. adds the storage when `--nfs` needs one, and checks it is mounted;
2. creates `octopushy-ct<ctid>`, gives it to 101654 with mode 0700, writes a test file as
   101654, and writes the marker (`octopushy ct<ctid>`, mode 0600);
3. writes the `lxc.mount.entry` line, through Proxmox's own configuration code and lock. It
   replaces or removes only the entry whose target is `srv/octopushy-backups`;
4. when the container does not see the share yet, which is always the case the first time, it
   asks, then stops Octopushy (the internal agent lets running applies finish), restarts the
   container and starts Octopushy again, with `.env` as it was;
5. checks that uid 1654 in the container sees the marker and can write the directory. If not,
   it stops there, and `.env` still points the backend at the directory it used before;
6. sets the three lines in `/opt/octopushy/.env`, recreates only the backend, and checks the
   backend sees the marker and can write.

`--remove` puts the backups back in `/opt/octopushy/backups` first, then deletes the entry. The
share stays mounted, unused, until the container restarts; it asks whether to restart now. It
leaves the storage, the directory, the marker and the backups on the NAS. On a stopped
container it deletes only the entry, for the case below.

Releases before scheduled backups have no `backup-share.sh`. `install.sh` for such a release
installs without the script, keeps backups in the container even when a share was asked for,
and prints the command to run after an update to a release that has it. `octopushy-update`
installs the script from the release it updates to, and leaves it as it is when that release
has none.

`octopushy-update` keeps the share: it changes only the image lines of `.env`, and leaves the
container's configuration alone. A host installed before the share existed has neither
script's current version. Get both once:

```sh
for script in update backup-share; do
  curl -fsSL "https://raw.githubusercontent.com/jcarcaboso/octopushy/v<version>/deploy/proxmox/$script.sh" \
    -o "/usr/local/sbin/octopushy-$script" && chmod 0755 "/usr/local/sbin/octopushy-$script"
done
```

From then on `octopushy-update` keeps `octopushy-backup-share` at the release it installs. An
older `octopushy-update` lets Docker create `/opt/octopushy/backups` for root, and the web
interface then reports it as not writable. Give it to the backend with
`pct exec <ctid> -- install -d -o 1654 -g 1654 -m 0700 /opt/octopushy/backups`.

### Clones and restores

`pct clone`, and a restore of a vzdump backup by root, copy the container's configuration with
the `lxc.mount.entry` in it: a clone copies every option but disks and network as it is, and a
restore keeps raw `lxc.*` options for root (others get a warning to add them by hand). They copy
the root disk too, with the backend's data volume, so the copy has the same database, backup
schedule included, and the same installation id in `/var/lib/octopushy/installation-id`.
Started as it is, the copy writes to the same directory under the same id, and each one prunes
the other's backups.

Before the copy's first start, on the Proxmox host:

```sh
octopushy-backup-share <newid> --remove    # stopped: deletes only the mount entry
pct start <newid>
# A new installation id: delete the file from the data volume and restart the backend.
pct exec <newid> -- sh -c 'rm -f "$(docker volume inspect -f "{{.Mountpoint}}" octopushy_data)/installation-id" && octopushy-compose restart backend'
octopushy-backup-share <newid> --remove    # backups to /opt/octopushy/backups, or --storage <another>
```

Between the start and the last line the copy's backend finds no marker, so it writes no
backups. See [backups](../../docs/backups.md) for the installation id.

### Checking it

- `octopushy-backup-share <ctid> --check` checks the marker from this host, from uid 1654 in
  the container and from the backend, and writes a test file from the last two. If the
  container started without the share, it says so and offers to restart the container.
- The web interface shows the destination by its label, and whether the backend found the
  directory, with its marker, and can write it. The backend checks that itself, so a share
  that went missing shows there.
- On the NAS, `octopushy-ct<ctid>` holds the `.opyb` files after the first scheduled backup.

### What to know

- **Writes wait for the NAS.** Proxmox mounts NFS `hard`, the Linux default: while a mounted
  NAS is unreachable, a backup in progress waits until it is back, and so does starting the
  container, which looks the share up.
- **Boot order.** Proxmox mounts an NFS storage when something uses it, such as its status
  checks every few seconds. The entry is not a Proxmox volume, so starting the container does
  not mount it. If the container starts at
  boot before the host has mounted the storage, it starts without the share; `--check` shows
  that and restarts it.

## Updating

On the Proxmox host:

```sh
octopushy-update <ctid> 0.2.0     # a release
octopushy-update <ctid> main      # main, as last published by hand
```

It removes the images no container uses, which earlier updates left behind, and pulls the
new images (nothing stops if that fails). The new images are never removed at this step, so
running it again after a failed or cancelled attempt reuses what that attempt pulled. Then it stops everything but
PostgreSQL (the internal agent lets running applies finish first), dumps the database to `/var/backups/octopushy/` on the host, snapshots the
container, takes `compose.yaml` from the matching Git ref (`v0.2.0`, `main`, or the
commit), sets the image tags in `.env`, and starts the project; `migrate` runs before the
backend. If `/api/health` does not answer within three minutes, it rolls the container
back to the snapshot: database, data volume, and configuration together. Once it answers,
the images the new version replaced are removed; the snapshot still holds them. It keeps the
three newest update snapshots (`--keep N`) and the five newest dumps. It changes only the image
lines of `.env`, so settings such as the [backup share](#backups-to-a-nas) stay.

Both removals take any image in the container that no container uses, not only
Octopushy's. Docker keeps every image a container uses, stopped ones too.

Wait for running provision runs to finish before you update; there is no automatic drain
yet.

**Updating from a release before 0.5.0.** Release 0.5.0 and later cannot use a
database created by an earlier release: its `migrate` refuses it, logs that a fresh database is
required, and `octopushy-update` rolls the container back. Start again with an empty
database instead ([what that means](../README.md#starting-again-with-a-fresh-database)):

```sh
pct exec <ctid> -- octopushy-compose down
pct exec <ctid> -- docker volume rm octopushy_postgres octopushy_data octopushy_agent
pct exec <ctid> -- octopushy-compose up -d postgres   # an empty database for the update to dump
octopushy-update <ctid> <version>
```

Then run setup with the new setup code, connect the lab repository, re-enter its variables,
re-enroll the internal agent with a new token (`pct exec <ctid> -- octopushy-agent-enroll 'opy1.…'`,
as on the first start) and any other agent, and trust each installation again. The key on
`mp0` stays. Migrations are forward-only: to go back after a successful update, roll back to its
snapshot (`pct rollback <ctid> octopushy-<time> --start 1`, then
`pct exec <ctid> -- octopushy-compose up -d`) rather than starting older images.

To make a release: run `just release <version>`, which sets the version in every file that
carries it (`scripts/release.sh` lists them), write the release notes in the top README, tag that
commit `v<version>`, and push the tag. The workflow checks that the tag matches those files, then
publishes `backend-<version>`, `frontend-<version>`, and `agent-<version>`.

## Service icons

A service shows the built-in logo of its name with no setup. For logos of your own:
`octopushy-update` replaces `compose.yaml`, so map a folder of icons in
`/opt/octopushy/compose.override.yaml`, which Compose reads too and updates leave alone. The folder must be in the
container first, for example as a read-only mount point: `pct set <ctid> -mp1 /mnt/nas/icons,mp=/srv/icons,ro=1`. Proxmox does not snapshot a container with a host directory as a mount point, so `octopushy-update` then needs `--no-snapshot`. Then:

```yaml
services:
  backend:
    volumes:
      - /srv/icons:/var/lib/octopushy/icons:ro
```

and `pct exec <ctid> -- octopushy-compose up -d backend`. See [service icons](../../docs/service-icons.md).

## Day to day

```sh
pct enter <ctid>                                    # a shell in the container
pct exec <ctid> -- octopushy-compose ps
pct exec <ctid> -- octopushy-compose logs -f backend
pct exec <ctid> -- octopushy-compose logs -f agent
```

The container applies Debian security updates by itself (`unattended-upgrades`). Docker
comes from Docker's repository and is updated with `apt upgrade` in the container.

**Docker in an LXC container depends on the host's kernel and AppArmor.** A Proxmox
upgrade has broken Docker in containers before. Snapshot the container before upgrading
Proxmox too, and check `octopushy-compose ps` afterwards. Proxmox recommends a VM for
Docker; the Compose project and `.env` move to a Debian VM unchanged, but
`octopushy-update` only handles containers.

## Removing

```sh
pct stop <ctid> && pct destroy <ctid>    # deletes the container, its volumes, and snapshots
rm /usr/local/sbin/octopushy-update /usr/local/sbin/octopushy-backup-share
```

The backup share's storage and the backups on the NAS stay; remove them with `pvesm remove
<storage>` and on the NAS.
