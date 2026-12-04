---
status: proposed
---

# Write scheduled backups to S3-compatible storage

[Scheduled backups](0012-scheduled-backups-to-a-mounted-directory.md) go to a directory the Proxmox host mounts. That needs
a host that can mount the share and someone to set the mount up, and a NAS that exports one. Many NAS systems, and every
cloud provider, offer an S3 API instead. So the schedule may write to a bucket of an S3-compatible store instead of the
directory, set entirely in the web interface. One destination is used at a time, and the directory stays the default and
works as before.

The server talks to the store with AWS's SDK, configured for stores that are not AWS: an endpoint URL, path-style
addressing by default, as MinIO and Garage need, and a region only to sign with. Recent SDKs add CRC checksum headers to
every upload, and sign payloads in chunks, and several S3-compatible stores refuse both. So checksums are sent only where
the API requires them, payloads are signed whole, and every upload request carries `Content-MD5` the server computes
itself. A bucket with Object Lock requires `Content-MD5` or a checksum on each upload, so this is also what makes such a
bucket usable. A backup is staged as for a directory, then sent in one request, or in parts when it is large. A failed
upload in parts is aborted. An object appears only once complete, so nothing like the directory's `.partial` file is
needed.

The access key ID is a setting; the secret key is a `system/` key in the store, like the passphrase, never returned, and
left out of a backup without secrets. Changing either needs the operator's password, and is told. A store on a NAS often
has a certificate it made itself. Rather than an option to skip validation, the schedule takes the SHA-256 of the
endpoint's certificate as a pin: with a pin, that certificate and no other is trusted; without one, the chain is checked
as usual. A failure says which certificate the endpoint showed, so the pin can be checked against the NAS and set.
Plain `http` is allowed for a LAN store, and the API says so for the page to warn: the backups are encrypted either way,
and the secret key never crosses the network.

Retention reads the same names as in a directory, under the bucket's prefix, and deletes only this installation's. It may
be turned off and left to the bucket's lifecycle. That is the point of Object Lock: a bucket with a default retention
keeps every version of a backup for that time, whatever the server asks. A delete only hides a backup behind a delete
marker, so a compromised server, with its keys, cannot destroy the backups made before it was taken over. A delete the
store refuses, as without permission to delete, is shown on the schedule's page, and never fails the backup. Looking at the bucket only lists it: a test object would stay behind in a bucket with Object Lock.

## Considered options

- **Mount S3 on the host with a FUSE file system and keep the directory.** Needs no new code in the server, but puts
  the credentials and a fragile mount on the host, and rename and fsync, which the directory relies on, do not hold.
- **A minimal S3 client of our own.** Fewer dependencies, but signing, multipart uploads, retries and the quirks of each
  store are what the SDK already does well.
- **Probe the bucket by writing a test object.** Tells whether writes are allowed before the first backup, but litters a
  bucket with Object Lock with objects nobody can delete.
- **Retention always by the server.** Simpler, but needs delete permission, which is what an attacker on the server would
  use to remove the history.
- **SFTP.** Also needs no host mount, but has no equivalent of Object Lock, and needs host key pinning and its own
  client.
