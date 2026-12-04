# Backups

A backup is an encrypted file of the installation's state that cannot be rebuilt from Git or the infrastructure. It
restores into a new installation only, from the setup page or the server's `restore` command. It is not a database
dump: it does not need the key-encryption key (KEK), it does not depend on the PostgreSQL version, and it holds no run
history, so a restore never replays work. Why it is built this way is in [ADR 0011](adr/0011-system-backups.md).

## What a backup holds

| Section | What |
| --- | --- |
| `users` | The operator accounts with their password hashes. Sessions are not kept: everyone signs in again. |
| `operator-tokens` | Operator CLI grants, as their hashes. A grant keeps working after a restore. |
| `repository-settings` | Where the lab repository is, its branch and credential kind, and the workflows source an operator confirmed. |
| `installation-trusts` | An operator's trust in each installation's endpoints. |
| `workflow-releases` | The commit each workflow release tag named when Octopushy first saw it, so a tag moved since is still not followed. |
| `resources` | Labs, installations, guests and services: which machine each guest is bound to, attachments and detachments. |
| `guest-configurations`, `guest-schedules` | Where each guest's setup stands, and the last slot each schedule dealt with. |
| `guest-access-keys`, `guest-host-keys`, `installation-snippet-keys` | The public halves and state of Octopushy's SSH keys. The private halves are `system/` keys in the store. |
| `store-entries`, `store-versions`, `deleted-store-keys` | The variable store: every key, every version of its value, and the last version of each deleted key. |
| `tofu-states`, `tofu-state-versions` | Every kept OpenTofu state of every guest and stage. |
| `agents` | Enrolled agents and their certificate serials. The agent CA is in the store, under `system/agent-ca/`. |
| `uptime-checks` | The last answer of each uptime check. |
| `service-icons` | The icon chosen or uploaded for each service. |
| `webhook` | The webhook's kinds. Its URL and signing secret are `system/` keys. |

It leaves out:

| Left out | Why |
| --- | --- |
| Revisions and their issues | The first sync after a restore reads the repository again. |
| Runs, steps, attempts, artifacts, secret releases | History. Work in flight is listed in the backup's manifest and never restored. |
| Changes made in the UI, and what their deploys generated | History; their commits are in Git. The values a deploy generated are store versions, which are kept. |
| Repository drafts | Their files are on a ref in the Git mirror, in the data volume. |
| Built images | They are files in the data volume and are built again. |
| Observations, uptime history, notifications | History. The next observation gathers what an installation has. |
| Enrollment tokens | Short-lived; make a new one. |
| The data volume | Logs, artifacts, the Git mirror, images and the session key ring. |
| The guests' own data | A backup is not a VM backup. |

`BackupRegistry` lists every entity as one or the other, and a test fails when an entity is in neither. Another test
holds the properties of each included entity, so a change to them has to change the format version too.

### Store values and the key

Store values and OpenTofu states are encrypted in the database under the KEK. A backup decrypts them while it is
written and puts them, in plaintext, inside its own encryption. A restore seals them again under the restoring
server's KEK, bound to the same key and version, or guest and version, as the store binds them. So a backup restores
with any KEK, and the KEK never leaves the server. The session key ring is not in it either.

## Secrets

A backup includes secrets by default, `system/` keys among them: the agent CA's key, the guests' SSH keys, the snippet
upload keys, the Git credential and the webhook's URL and secret. Without them a restored installation cannot reach its
guests, and every agent must enroll again. This is the one place `system/` keys leave the server. Only an operator
signed in to the web interface can take a backup, after typing their password again; an operator token cannot, and
every backup is told as a `backup-created` notification.

A backup **without secrets** leaves out:

- the values of every secret entry, and every `system/` key but one kind, with all their versions;
- what exists only to point at a `system/` key: the guests' access and host keys, the snippet keys, the agents and the
  webhook settings.

Plain variables, OpenTofu state and everything else are kept. So are the containers' host-key pins,
`system/container-host-key/<guest id>`: they are plain, hold only the fingerprints Proxmox logged when it made the
container, and could not be read again after a restore, since Octopushy reads them only from the provision run that made
the container. A version is kept only when its entry is: the store is filtered by an allow-list, never by what to drop.

The manifest lists the keys left out, and the restore
answers with them. Each one keeps its last version number, as a deleted key does, so a value entered again never takes
a number the old value had. After restoring such a backup, enter the secrets again on the Variables page and the Git
credential on the Repository page, enroll the agents again, set the webhook again, and expect each guest's next
provision plan to give it a new access key.

A backup is encrypted either way. OpenTofu state, password hashes and plain variables are sensitive too.

## Taking a backup

**From the web interface**, choose a passphrase of at least 12 characters and type your password. The download is
`octopushy-<UTC date and time>.opyb`. Keep the passphrase apart from the file: nobody can open the file without it,
Octopushy included.

**From the API**, `GET /api/system/backup` (`getBackupSummary`) tells how many secret entries and `system/` keys a
backup without secrets would leave out, how many agents would have to enroll again, and which runs are not settled.
`POST /api/system/backup` (`createBackup`) takes `{ "password", "passphrase", "includeSecrets" }` and answers with the
file. Both need a session cookie. A wrong password answers 403, and counts with sign-in attempts.

**From the command line**, for an installation without the web interface at hand:

```sh
docker compose exec -T -e OCTOPUSHY_BACKUP_PASSPHRASE backend \
  /opt/octopushy/octopushy-server backup /var/lib/octopushy/octopushy.opyb
docker compose cp backend:/var/lib/octopushy/octopushy.opyb .
docker compose exec backend rm /var/lib/octopushy/octopushy.opyb
```

The passphrase comes from `OCTOPUSHY_BACKUP_PASSPHRASE`, or as one line on standard input. `--without-secrets` after
the file name leaves secrets out. The command refuses to overwrite a file, writes it with mode `0600`, and names `cli`
as who took it.

A backup reads everything from one snapshot of the database, in one read-only transaction, and takes no lock: runs go
on while it is written. A run that is not settled is listed in the manifest's `unsettledRuns` and is not restored.

## Restoring

A backup restores only into an installation without an account. The new server may have started and made its agent
CA and repository settings, which the restore replaces; anything else in the database refuses the restore, which then
changes nothing. The restore is one transaction: any error, a wrong checksum or row count included, leaves the
database as it was. It starts by locking the `users` table, as account setup does, so a setup and a restore that race
never leave two sets of accounts: whichever comes second finds the other's account and is refused.

**From the setup page**, give the file, its passphrase and the setup code. `POST /api/setup/restore` (`restoreBackup`)
needs no session, and checks everything it can before it reads the body:

1. Once an account exists, it answers 404, whatever is sent.
2. The setup code comes in the `X-Octopushy-Setup-Code` header. Without it, or with a wrong one, it answers 403.
3. Only then is the body allowed to be larger than any other request, up to 512 MiB;
   `Octopushy:Backups:MaxRestoreBytes` changes that. A `Content-Length` above it answers 413 at once.
4. The body is `multipart/form-data` with two parts in this order: the field `passphrase`, then the file in the part
   `file`. The file is read as it arrives, never held whole; its header and the passphrase are checked before anything
   is written. Parts in another order answer 400.

Restores have their own rate limit, ten per address in fifteen minutes, apart from sign-in's, so failed restores never
keep anyone from signing in. It answers with what the backup was: when it was
taken, by whom, with which release, whether secrets are in it, the keys left out, the rows of each section and the runs
that were not settled. Then the server stops, so it starts again with what was restored: what it loaded at start, such
as the agent CA, is not that. The Compose file restarts it (`restart: unless-stopped`), as it does when the server
loses its database lock. Run any other way, start it again yourself.

**From the command line**, with the backend stopped and a new, empty database:

```sh
docker compose stop backend
docker compose run --rm -T -e OCTOPUSHY_BACKUP_PASSPHRASE -v ./octopushy.opyb:/restore/octopushy.opyb:ro \
  backend restore /restore/octopushy.opyb
docker compose start backend
```

It takes the server's database lock, so it never runs beside a server, and creates the KEK if the installation has
none. It exits non-zero with the reason on failure.

A failed restore answers with a problem whose `type` says why:

| `type` | Status | Why |
| --- | --- | --- |
| `urn:octopushy:backup:wrong-passphrase` | 400 | The passphrase does not open the file. |
| `urn:octopushy:backup:not-a-backup` | 400 | The file is not an Octopushy backup. |
| `urn:octopushy:backup:damaged-header` | 400 | The file's plaintext header does not match its checksum. |
| `urn:octopushy:backup:truncated` | 400 | The file ends before its last part. |
| `urn:octopushy:backup:corrupt` | 400 | A part does not authenticate, or what the file holds does not match its manifest. |
| `urn:octopushy:backup:newer-format` | 400 | A later release wrote it; restore it with that release or a later one. |
| `urn:octopushy:backup:not-empty` | 409 | The installation has data of its own. |

Once an account exists the endpoint answers 404. A missing or wrong setup code answers 403, a body that is not
`multipart/form-data` 415, and too many restores from one address 429.

## After a restore

- **Agents are paused.** Each restored agent comes back paused, as if a person had paused it on the Agents page, so
  nothing runs until you resume one. Its certificate is still trusted, since the agent CA is restored.
- **OpenTofu state is as of the backup.** A guest changed after the backup has a state older than its machine. Compare
  the guests' pages with Proxmox before resuming agents and approving plans.
- **Each guest gets a provision run.** Runs are not restored, so the first sync proposes a provision run for every
  guest Octopushy manages; an attached one gets none. Its plan compares the restored state with the machine. A plan without changes settles it; any other plan
  waits for approval as its policy says. Nothing is dispatched while the agents are paused.
- **Reservations are cleared.** A guest whose first apply had not finished keeps no claim on its VMID: a machine found
  there is refused as foreign until a person attaches it. A reservation leans on earlier observations, which are not
  restored.
- **What is told.** The first notification is `system-restored`. Notification ids go on after the backup's, so a webhook
  receiver never drops a new event as one it has seen, and the webhook sends what is told from the restore on.
- **Everyone signs in again**, with the passwords they had at the backup. The setup code is deleted.
- **Old authorizations come back.** A restore brings the installation back to the backup, grants and accounts included:
  an operator token revoked after the backup works again, each account has the password hash it had then, and an
  agent removed after it is enrolled again, with a certificate the restored CA trusts.

### Reconcile before resuming agents

As in [the recovery rehearsal](recovery-rehearsal.md#3-reconcile-what-happened-after-the-backup), look at what happened
after the backup before letting anything run:

1. **Revoke operator tokens** that were revoked after the backup, or any you do not recognise, under **Operator access**.
2. **Rotate passwords** that may have leaked since the backup was taken: the restored hash is the one the backup holds.
   Octopushy cannot change a password yet, so this step waits for that; until then, keep a backup file and its
   passphrase as safe as the passwords in it.
3. **Remove agents** on the Agents page that were removed after the backup, and any host that no longer should run
   work; an agent that
   switched to a certificate issued after the backup is unknown here and has to enroll again.
4. **Compare guests with Proxmox**, and secrets with what was rotated since: a credential revoked after the backup is
   active again here. Rotate it again.
5. Then resume one agent, and approve plans one guest at a time.

A backup holds no artifacts or logs, so a restored installation shows no run history. Keep the old installation's data
volume if you need it.

## The file

A `.opyb` file is a plaintext header, then the content in encrypted parts.

- **Header.** Magic bytes, a length, a JSON object, and the SHA-256 of all three. The JSON names the format version (1),
  the key derivation (PBKDF2-HMAC-SHA256, 600,000 iterations, a random 16-byte salt), the cipher (AES-256-GCM), the
  part size (64 KiB) and a check value derived from the passphrase, which tells a wrong passphrase apart from damage.
- **Parts.** Each part is a flag byte, a length, and AES-256-GCM ciphertext. Its nonce is the part's number and whether
  it is the last; its associated data is the header's SHA-256. A part changed, moved, dropped or taken from another
  file fails, and so does every part after a changed header. A file that stops before its last part is cut short.
- **Content.** A tar archive: one or more JSON Lines files for each section, `sections/<section>/00001.jsonl` and on,
  each row an object of the entity's properties, then `manifest.json`. The manifest holds the format version, the
  release, the latest migration, when and by whom it was taken, whether secrets are in it, each section's rows, files
  and SHA-256, the keys left out, the runs not settled, and the last notification id.

A release reads every format up to its own. A later format brings rows of the older ones forward in
`BackupSection.Upgrade` before they are read.

## Backups and the recovery rehearsal

[The recovery rehearsal](recovery-rehearsal.md) restores a native `pg_dump` with its original KEK. That keeps run
history and uncertain work, and is tied to one schema and the original key. A backup is the other way round: it holds
only what cannot be rebuilt, restores with any key, and starts the restored installation with no history and its
agents paused. The KEK and the data volume are still worth keeping, as [deploy/README.md](../deploy/README.md#what-to-keep-safe)
says, for logs, artifacts and a full rollback.
