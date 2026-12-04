---
status: proposed
---

# Back up the system in our own encrypted format

An operator can download a backup of the installation from the web interface and restore it into a new one. A
backup is our own format and not a `pg_dump`. A dump only restores with the same binary, schema and PostgreSQL
major version. It is useless without the original KEK, which is kept apart from it on purpose. It also carries run
history, including work in flight, which a restore must never replay. A backup holds the state that cannot be
rebuilt: the variable store, OpenTofu state, guest and installation keys, trust confirmations, agents and their
CA, operators, and the settings the interface edits. It leaves out what can be rebuilt or is only history:
revisions (synced from Git again), runs, logs, artifacts, built images, observations and notifications. Every
entity is listed as included or excluded, and a test fails when a new one is not, so backups cannot quietly
drift from the schema.

A backup is always encrypted with a passphrase the operator chooses when downloading it, with what .NET already
has: PBKDF2-HMAC-SHA256 for the key and AES-256-GCM over 64 KiB parts, each part's nonce its number and whether it is
the last, so a file changed, reordered or cut short fails. Inside is a tar archive of one JSON Lines file per entity
and a manifest with each section's row count and SHA-256. Store values and OpenTofu states are decrypted with the KEK
at export and sealed again under the restoring installation's KEK, so a backup does not depend on the KEK and the KEK
never leaves the server. Encryption is not optional, even without secrets: OpenTofu state, password hashes and plain
variables are sensitive too. The format has a version; a release reads every version up to its own.

Secrets are included by default, `system/` keys among them. This is a deliberate exception to keeping `system/`
keys away from operator endpoints: without them a restored installation cannot reach its guests, and every agent
must enroll again. The exception is narrow. The download needs an interactive session and the operator's
password, automation tokens cannot take one, and every backup is recorded as a notification. An operator can
choose to leave secrets out. The backup then omits the values of secret entries and every `system/` key but the
containers' host-key pins, which are public fingerprints that could not be read again, with what
exists only to point at them: agents, the guests' and installations' key records and the webhook. Its manifest lists
the omitted keys so they can be entered again after a restore, and each keeps its last version number, so a value
entered again never reuses one.

A backup restores only into an installation without accounts, from the setup page with the setup code or from
the server's `restore` command, and never over a live one. Once an account exists the setup page's endpoint answers
404, and it checks the setup code, sent in a header, before it accepts a body larger than any other request. The installation may hold only what a new server makes
by itself, its agent CA and repository settings, which the restore replaces; anything else refuses it. Restoring
into a running installation would roll back authorizations and state behind the infrastructure's back, and could
leave two controllers acting on the same targets. The restore is one transaction, and a server restored through
the setup page stops once it has answered, so it starts again with the restored CA rather than the one it loaded.

After a restore the repository syncs again and every agent comes back paused, so nothing runs until a person
resumes one. Runs are not restored, so the first sync proposes a provision run for each managed guest, and its plan
compares the restored OpenTofu state with the machine: that state may be older than the VM. Reservations of VMIDs
are cleared, since they lean on observations, which are not restored. The first notification says all this.

## Considered options

- **Download a `pg_dump` and the data volume.** Complete, but it is tied to one version, needs the KEK
  separately, and restores in-flight work.
- **Leave `system/` keys out of every backup.** Keeps the rule without exception, but turns every restore into
  re-enrolling agents and re-keying guests, which is the work a backup exists to avoid. It stays available as the
  "without secrets" choice.
