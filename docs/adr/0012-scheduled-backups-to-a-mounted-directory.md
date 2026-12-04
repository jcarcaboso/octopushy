---
status: proposed
---

# Write scheduled backups to a directory the host mounts

Octopushy takes [backups](0011-system-backups.md) on a schedule and writes them to a NAS, so a lost disk or host does not
take them along. The server does not mount the share itself. It runs as an unprivileged user in an unprivileged Proxmox
container, where the kernel refuses NFS mounts, and giving it the privilege to mount would widen what a compromised server
can do on the host. So the Proxmox host mounts the share and binds one directory of it into the container, as an optional
bind mount rather than a Proxmox mount point, so the container still starts while the NAS is down. To the server the
destination is only a directory. It never creates it or changes its mode, and reports when it is missing, not writable
or not answering. An optional mount that did not happen leaves the empty folder beneath it, which looks like a working
directory on the wrong disk. So the install puts a marker file on the share and tells the server to require it: without
the marker, the share is not mounted and nothing is written or deleted. Whatever the host can mount, NFS, SMB or a local disk, works the same, and the server holds no
NAS credential.

Retention deletes only files named with this installation's id, a random id made once and kept in the data directory,
outside the database, so no backup carries it. A directory may be shared: a restore rehearsal beside the original writes to
the same share, and so may a second installation. Deleting by age or by pattern alone would let one installation delete
the other's backups, possibly the only good ones. With the id in the name, each keeps its own newest files and leaves
everything else alone. Names of its own dated ahead of the clock are ignored, and the backup just written is always kept,
so a planted file cannot push it out. An Octopushy restore also turns the schedule off, so a restored copy never starts
writing beside the original by itself. This protects only copies made through Octopushy: a container cloned or restored
by Proxmox carries the data directory, the id with it, and the schedule as it was, so its id file has to be deleted, or
its schedule turned off, by hand.

The passphrase is kept in the variable store as a `system/` key, under the KEK, since nobody is there to type it at three
in the morning. It does not make a file easier to open: anyone who can read the store already holds every secret a backup
holds. A scheduled backup that succeeds is not told, unlike a download, since it would be told every day. A failure is told,
and so is every change of the schedule, naming who made it and whether its backups include secrets.

## Considered options

- **Mount NFS from the server.** Needs a privileged container or `CAP_SYS_ADMIN`, both far more than writing files needs.
- **SFTP or S3 from the server.** Works without the host, and suits a NAS that cannot export a share. It needs a credential
  in the store, host key pinning, and a client in the server. Worth adding later as a second kind of destination; the
  naming and retention here carry over.
- **Retention by age across the directory.** Simpler, but deletes another installation's files.
