# Octopushy

A self-hosted operations control plane for a homelab. Definitions live in Git; Octopushy
plans each change, waits for approval where a resource's policy asks for it, applies
exactly what was approved through agents, and keeps a visible record of every step.
The vocabulary is in [CONTEXT.md](CONTEXT.md).

## Status

Milestone 1 has shipped, up to release 0.15.1:

- Definitions as [versioned workflows](docs/workflows.md): a guest or service names `<workflow>@<major>`
  or `@<major>.<minor>`, resolved from the release tags of a
  [workflows repository](docs/workflows.md#workflows-from-their-own-repository), or from the lab repository's own
  `workflows/`. A tag never moves, and a new minor release reaches every guest on its major under that guest's policy.
- Proxmox VMs and LXC containers provisioned, verified and retired with OpenTofu, with state kept by Octopushy. A VM
  Octopushy creates gets an SSH host key Octopushy generated, and a container's keys are pinned from the Proxmox task
  that created it, so neither needs a person to pin it ([host key trust](docs/guest-configuration.md#host-key-trust)).
- [Guest setup with Ansible](docs/guest-configuration.md) once a machine exists, and
  [services](docs/workflows.md#services-and-their-runs) of OpenTofu and Ansible stages.
- Actions on a schedule declared in Git, and SSH access keys that Octopushy manages and rotates.
- A [repository editor](docs/repository-editor.md) that publishes drafts as commits.
- [Worker routing](docs/worker-routing.md): work goes to an agent that was just shown to reach what the step
  connects to, from where the step connects, without location labels.
- [Changes from the UI](docs/changes-from-the-ui.md): a guest or service is edited from its workflow's inputs schema, upgraded
  to a newer major, or a guest removed, and each change is one commit to the lab repository, compare-and-swap against the
  commit its form was loaded from and authored by the operator. Octopushy syncs it at once, and its change page follows it
  through plan and approval to applied. This needs `Octopushy__RepositoryEditor__PublishEnabled=true` and a repository
  credential that can push, such as a deploy key with write access.
- A [workflow wizard](docs/changes-from-the-ui.md#the-workflow-wizard), **New machine** on Nodes: pick a workflow, a node
  and a name, fill in its form, and deploy a new VM guest or service as one commit. It does not offer container workflows
  yet. A workflow can ask for generated values, such as the next free VMID or a one-time agent enrollment token put in the
  store, and a deploy can approve its first plan in the same click when that plan only creates.
- Proxmox installations observed through their API, next to what Git declares. An
  installation can be [observed only](docs/safety-boundary.md), and no plan may change,
  remove or import a machine that is not its run's own.

New in 0.15.1:

- **Reclaim disk space button**, from #265: in the machine **Disk** section, the reclaimable space chip now turns into a
  **Reclaim X.X GiB** button when the machine's workflow offers `clean-disk` and reclaimable space is above 0, opening
  the action confirmation dialog directly. **Refresh** keeps targeting `disk-report` even after the latest saved report
  came from `clean-disk`, and `0.0 GiB` entries in the **Deleted files still open** banner are hidden.

Upgrading from 0.15.0: a web interface change only. No migration and no agent contract or Ansible image change.

New in 0.15.0:

- **Machine disk reports in the UI**, from #261: a configure run can now pass structured disk usage data back via
  `octopushy_disk` in `set_stats`. The `octopushy_recap` callback caps it at 8 KiB inside the 32 KiB control line,
  the agent masks every string and drops it on failed or uncertain runs, and the server validates and keeps the latest
  report per guest. Machines with a disk report show a dedicated **Disk** section below Facts with free space, a
  proportional bar (reclaimable, kept, system and free), Summary, Reclaimable and Largest kept tabs, deleted-open and
  T3-unknown notices, a Refresh action trigger and a link to the run. Machines without a report omit the section.
- **Frontend dependency updates**, from #261: updated `vite` to 8.4.4 (past GHSA-p4f5-76q4-ffq7) and added `semver`
  overrides (`^6.3.2`, `^7.8.6`, past GHSA-rfgr-cjwv-66j6).

Upgrading from 0.14.4: one additive migration (`GuestDiskReport`, adding `guest_configurations.disk_report`). Agents at
0.14.4 keep working; upgrade an agent and use the new Ansible image (`ansible-2.21.5-8e1620d189b7`) to carry
`octopushy_disk` reports.

New in 0.14.4:

- **Opaque confirmation dialogs over the yellow blocks**, from #254: since 0.14.3 a confirmation opened from an approval,
  a waiting run or a run's verdict, such as Approve run, took the block's dark ink and see-through tints and drew over
  the yellow. Dialogs now open at the end of the page and keep the theme's own surface and text.

Upgrading from 0.14.3: a web interface change only. No migration and no agent contract or Ansible image change.

New in 0.14.3:

- **Readable text on the yellow and verdict blocks**, from #251: what is nested in an approval, a waiting run or a run's
  verdict, such as the prepared values of a configure approval, drew the theme's grey and white text on the fill, at
  about 1:1 on yellow. Inside a solid block the text, line and surface colours now turn to the block's ink, in every
  theme. File-diff section labels, filter chip counts, zero plan counts and a failed run's verdict line in Paper also
  reach 4.5:1 now.

Upgrading from 0.14.2: a web interface change only. No migration and no agent contract or Ansible image change.

New in 0.14.2:

- **`--tool-env` on the agent**, from #246: `--tool-env NAME` (or `OCTOPUSHY_TOOL_ENV`, repeated or comma-separated)
  gives every tool a variable from the agent's own environment, such as `GITHUB_TOKEN` for a prepare playbook that reads
  GitHub's API and would otherwise share the 60 unauthenticated requests an hour of its public address. It reaches
  local and container runtimes, preview and prepare included, never on a command line; values are masked in attempt
  logs. A name that is unset or empty stops the agent at start, and names the agent or its tools depend on (`PATH`,
  `HOME`, proxies, `LD_*`, `OCTOPUSHY_*`, `ANSIBLE_*`, `SSH_*`, ...) are refused. Give only a token that reads public
  releases. See the [agent README](agent/README.md) and the amended
  [ADR 0004](docs/adr/0004-guest-configuration-trust.md).

Upgrading from 0.14.1: no migration and no agent contract or Ansible image change. Agents at 0.14.1 keep working;
upgrade an agent to use `--tool-env`.

New in 0.14.1:

- **Built-in service logos**, from #244: a service with no icon set shows the logo of its name, so `grafana` shows
  Grafana's, from about 2,600 logos shipped inside the backend ([selfh.st/icons](https://selfh.st/icons), CC BY 4.0).
  Nothing is loaded from other hosts and no folder is needed. `pihole` finds `pi-hole`; nothing looser is tried. A file
  of the icons directory named after the service still comes first. Change icon lists the built-in logos under your
  own files, for a service whose folder is not named after its software, and its upload field now comes first. See
  [service icons](docs/service-icons.md).
- **Services grouped by domain**, from #244: the Services list opens grouped By domain. Not grouped and By machine stay
  in its Group menu.
- **`serde_json` 1.0.157 in the agent**, from #244: past RUSTSEC-2026-0649 and RUSTSEC-2026-0650, both against earlier
  versions.

Upgrading from 0.14.0: no migration. No agent contract or Ansible image change: agents at 0.14.0 keep working, and
upgrading them brings the `serde_json` update. A service that showed its first letter shows a logo when one has its
name; if it is the wrong one, choose or upload another under Change icon. The backend image grows by about 2.6 MiB.

New in 0.14.0:

- **The web app rebuilt as a control center**, from #241 and #242: a sidebar of Home, Services, Machines, Nodes, Runs
  and Vault, with everything configured rarely under System. A top bar on every page carries a command bar (`/` or
  Ctrl K), the repository sync, the runs in progress, the runs waiting for approval and **Down now**: what is wrong at
  this moment, worked out from current state and [uptime checks](docs/uptime.md), one row per thing with the one action
  that leads to fixing it. Home shows what waits and what is down, then the nodes with a launcher or a map of the lab.
- **Flat lists with a side panel**, from #241: Services, Machines and Nodes each list everything of their kind across
  the lab, what needs attention first with its cause in words, and a row's detail opens beside the list. Nodes compares
  CPU and memory in use and allocated, and says whether a machine of a given size fits: memory decides, and cores over
  the node's total are a warning. **New machine** is a dialog on Nodes and Machines and replaces the Deploy page.
- **The Vault**, from #241: credentials listed under the service or machine that uses them, with Copy and Show, and a
  secret holding an env file split into one row per key once revealed. The key tree of the old Variables page is its
  Keys tab. A value shown on one row is concealed again on the next, and none is kept after Hide, Copy or signing out.
- **Simple or Advanced**, from #241: one switch for the whole app, with four toggles on top of it. Advanced adds the
  technical columns, the 30-day strips, unmanaged machines, definitions and the Keys tab.
- **Themes and logo colours**, from #241: Graphite, Ink, Abyss, Plum and the light Paper, and the colours of the logo,
  under System, Appearance. A VM and a container have different icons, and a service's icon sits on a plate ringed in
  the service's colour.
- **System**, from #240 and #241: Repository, Editor, Agents, History, Tokens, Backup and Appearance are tabs of one
  page. Backup shows the plan in one band and each place a backup can go in its own pane, and a bucket can be saved
  without sending backups to it yet. History is the old Notifications page; the bell is gone, and pop-ups for new
  events stay.
- **Approvals**: Approve all approves the runs and fingerprints shown when its dialog opened, not whatever is waiting
  when it is confirmed (#242). Approve and Reject on a run's own page now ask for confirmation (#241).
- **Gone**: the Overview's lab-wide figures and the Inventory's free-text search. Down now and the command bar take
  their place.

Upgrading from 0.13.1: no migration. No agent contract or Ansible image change: agents at 0.13.1 keep working. Old
addresses such as `/inventory`, `/variables`, `/deploy` and `/settings` redirect to their new pages. The theme, the
logo's colours, pinned services and the Simple or Advanced choice are kept per browser.

New in 0.13.1:

- **Faster test suite**, from #237: tests covered exactly by the approval characterization pins are gone, and tests that
  never touch the database run without PostgreSQL. The engine's dispatch window (still 200) and the OpenTofu executor's
  timeout unit can now be lowered by tests. Nothing changes for operators.

Upgrading from 0.13.0: no migration. No agent contract or Ansible image change: agents at 0.13.0 keep working.

New in 0.13.0:

- **Back up and restore the system**, from #233: **Download backup** on the Backup tab of Settings writes an encrypted
  `.opyb` file of everything that cannot be rebuilt: the variable store, OpenTofu state, guest and installation keys,
  agents and their CA, operators and settings. Secrets are included unless turned off, and the file is always encrypted
  with a passphrase chosen at download. A backup restores only into a new installation, from the setup page with the
  setup code or with the server's `restore` command; agents come back paused ([backups](docs/backups.md)).
- **Scheduled backups to a NAS share**, from #234: the server takes backups on a cron schedule into a directory the
  Proxmox host mounts from an NFS share, and keeps the newest of its own. `octopushy-backup-share <ctid>` sets the share
  up on the host, and `install.sh` takes `OCTOPUSHY_BACKUP_STORAGE` or `OCTOPUSHY_BACKUP_NFS`
  ([backups to a NAS](deploy/proxmox/README.md#backups-to-a-nas)).
- **Scheduled backups to an S3-compatible bucket**, from #235: the Scheduled backups card can send them to MinIO,
  Garage, Ceph or a cloud store instead, with nothing set up on the host. A bucket with Object Lock keeps them even from
  a server that was taken over, and a store with its own certificate is trusted by its SHA-256
  ([to an S3 bucket](docs/backups.md#to-an-s3-bucket)).
- **Updates keep the target images**, from #232: `octopushy-update` no longer prunes images an earlier attempt pulled,
  so running it again does not download them twice.

Upgrading from 0.12.1: three migrations add the backup schedule and its webhook kinds; scheduled backups start off.
`octopushy-update` installs `octopushy-backup-share` from this release. No agent contract or Ansible image change:
agents at 0.12.1 keep working.

New in 0.12.1:

- **Removing a service**, from #229: deleting a service's folder, in Git or with **Remove** on its page, proposes a
  removal run built from the revision it was last applied from. The workflow's removable stages run in reverse order
  under one approval and the service's destructive policy: OpenTofu stages destroy, and an Ansible stage runs its new
  optional `remove:` playbook, always counted as destructive. Once it finishes, the service is retired and its runs
  stay on record. **Plan removal** on the service page proposes it again ([removal](docs/workflows.md#removal)).
- **Detaching a service**, from #229: **Detach** forgets a service and leaves what it deployed on the guest, with no
  removal run. A service whose folder was already deleted offers **Detach instead** on its page and in the Inventory
  details, typed to confirm. Detaching deletes its OpenTofu state and takes it off the Inventory's problems.
- **Updates prune old images**, from #230: `octopushy-update` runs `docker image prune --all` before the pull and again
  once the new version answers, so the container's disk no longer fills up release by release.

Upgrading from 0.12.0: no migration. On the first sync, a service whose folder was already deleted and whose workflow
declares removal steps gets a removal run proposed, which waits for approval as its policy says; use **Detach instead**
to keep what it deployed. A service with no removal steps stays *missing* until restored or detached. No agent contract
or Ansible image change: agents at 0.12.0 keep working.

New in 0.12.0:

- **Duplicate and move a variable**, from #222: the Details tab of a variable-store entry has a **Key** section with
  **Duplicate** and **Move**. `POST /api/variables/duplicate` and `POST /api/variables/move` copy the active value,
  visibility and description to a new key on the server, re-sealed under the new key, so a secret never leaves the
  backend. Neither overwrites an existing key or touches a `system/` key. Move applies Delete's guards, so a key a
  definition holds or an unfinished run uses stays put, and removes the source in the same transaction.
- **What fails, on the Inventory**, from #227: a row's mark combines its uptime checks with its deploy status, and nodes
  and machines show the worst of everything under them with a count of what is wrong or waiting. A **Needs attention**
  strip above the columns lists each item with its reason, since when, and one way to deal with it.
- **The files a run will change**, from #227: a configure run waiting for approval sums up what moves in chips (the
  workflow's version, the prepared values and the repository files that changed), names the preview hash and commit the
  approval binds to, and shows each changed file's diff and its tasks by role. A configure run records the commit ranges
  its changed files were found between, and the new `GET /api/runs/{id}/diff` reads Git's unified diff of them from the
  mirrors, at most 200 files and 512 KiB ([guest configuration](docs/guest-configuration.md)). It is shown only: none of
  it reaches an agent, the preview document or what the approval names.

Upgrading from 0.11.5: no migration. A guest's first run and runs made before 0.12.0 have no diff to show. No agent
contract or Ansible image change: agents at 0.11.5 keep working.

New in 0.11.5:

- **Prepared lists matched by name**, from #220: a list of objects in a configure run's prepared values was compared by
  index, so a tool added at the front of `tools` moved every tool down one slot and the run page and runs list showed
  each tool's release against its neighbour's. When every object in a list has a unique `name`, `id` or `key`, its
  items are now compared by it and shown by it, `claude` and not `tools[1]`; other lists of objects keep their index.

Upgrading from 0.11.4: no migration. Runs made before it keep the What changed they stored; their page recomputes. No
agent contract or Ansible image change: agents at 0.11.4 keep working.

New in 0.11.4:

- **What a run changes**, from #216: a configure run's page grouped its prepared values as a raw key and value table, so a
  long address collapsed to one letter per line, and nothing said which playbook ran. The page now groups them into
  things: a group with a version or tag, or an address next to its checksum, is one line with its old and new release,
  and the raw values open below it. Plain values keep one line per path, and unchanged values fold behind a toggle. A
  configure run is titled by its action and playbook, and a new section lists the tasks its preview listed.
- **A What changed column in the runs list**, from #216: run summaries gain `action` (configure runs only) and `changes`,
  the names and old and new values of what the run changes, null when it compared nothing and empty when it found
  nothing new. Run tables show the action as the run's title and a **What changed** column, and neighbouring runs of the
  same title and reason that found nothing new fold into one row that opens. The values are stored on the run and in
  `GET /api/runs`, capped at 20 lines and 200 characters per string. The server's grouping is a port of the
  frontend's, and both are checked against `contracts/examples/run-changes.json` so they cannot drift.

Upgrading from 0.11.3: one migration, `RunListSummary`, which adds two nullable columns to `runs` and runs on start.
Runs made before it have no summary, so their page keeps the raw table and their row has no What changed. Stop the old
backend before starting the new one: only one server may own the database. No agent contract or Ansible image change:
agents at 0.11.3 keep working, and the new run-summary fields are additive.

New in 0.11.3:

- **Host keys stored as plain, and a secret made plain**, from #214: **Set** on a referenced key that a definition names
  as a host key (`access.hostKey`, `snippets.hosts.<host>.hostKey`) now starts as Plain, since runs refuse a host key
  stored as a secret. A secret that should have been plain can be fixed with **Make plain**, on the entry's warning or in
  its Details. You enter the value again, every secret version is deleted, and the value becomes the next version,
  plain. The key stays, and a run blocked on it continues. It is refused while a definition, run or attempt still holds
  one of the secret's versions. See [making a secret plain](docs/credential-lifecycle.md#making-a-secret-plain).
- **Live repository sync**, from #212: Sync now stays locked until the sync ends, and the sync shows as the first row of
  the Repository history with its phase (fetch, workflows, validate, apply) and the fetched commit. A sync that finds
  nothing new ends as "Up to date".

Upgrading from 0.11.2: no database migration, agent contract change or Ansible image change. Agents at 0.11.2 keep
working.

New in 0.11.2:

- **HTTP uptime for machines**, from #209: a guest link with `check: true` gets the same HTTP check and history as a
  service link. This works for attached appliances such as Home Assistant without SSH access or an agent inside the
  guest, and for managed guests too. The Inventory and machine page show the checks, and the Overview counts them under
  Machines. Links stay display-only by default; existing SSH checks are unchanged. Changing a link starts no provision
  or configure run. See [uptime](docs/uptime.md).

Upgrading from 0.11.1: no database migration, agent contract change or Ansible image change. Deploy the backend and
frontend before adding `check` to guest links; earlier backends and offline validators reject the field. Existing agents
that support HTTP uptime checks keep working without an upgrade.

New in 0.11.1:

- **Pick what a purge deletes**, from #205: the purge dialog groups unused secrets by node, each secret and each node can
  be ticked or unticked, **Select all** and **Clear all** act on what the filter shows, and only the ticked secrets are
  sent. A secret can also be excluded from purge, from the dialog or its Details tab: the flag is saved on the store
  entry, so no purge deletes it until it is included again, and the purge endpoint keeps an excluded key and says why. It
  is `POST /api/variables/purge-exclusion`, and `VariableDto` reports `purgeExcluded`.
- **Attached guests need no hardware or network**, from #204: a `machine: attached` guest runs no machine stage, so it is
  checked against its workflow's inputs schema without `hardware` and `network` in the top-level `required`; what it does
  write is still checked. This applies to loading the repository, offline validation and the change form.
- **A faster agent under load**, from #207: accepting an assignment used to write its workspace and durable marker, and
  acknowledging a result removed them, inside the connection's select loop, so every attempt's fsyncs queued behind
  every other's and logs, results and heartbeats waited behind them. Those writes now run on the blocking pool, on the
  attempt's own task. On the new evals, 64 reads at limit 8 go from 625 ms to 80 ms, and shutdown under load from 185 ms
  to 28 ms.

Upgrading: one migration, `PurgeExclusion`, which adds a column to the store's entries, runs on start. Stop the old
backend before starting the new one: only one server may own the database. The agent contract does not change: agents at
0.11.0 keep working, and updating them to 0.11.1 brings the performance work. No Ansible image change.

New in 0.11.0:

- **Reports and peers**, from #201 and [ADR 0010](docs/adr/0010-guests-report-to-their-peers.md): a workflow with a setup
  stage can declare `reports`, the values its playbooks hand back with `set_stats` as `octopushy_reports`, each with a
  pattern, and `peers`, a path into a guest's inputs that names other guests. Octopushy keeps a value only from the
  guest's own configure run whose playbook ended as it meant to, over the guest's pinned host key, and gives it to the
  guest's peers in `octopushy.peers`. What a run gets is fixed when the run is made and goes into the manifest the
  approval covers, and a change proposes the guest's setup once, with the reason `peer`. A guest can no longer set, in
  `inputs`, `secrets` or `secretFiles`, a var that approving an outcome of its workflow sets. See
  [workflows](docs/workflows.md#reports-and-peers).
- **Wake a Proxmox host**, from #198: a host whose `installation.yaml` gives it `wakeOnLan` (a `mac` and an optional
  `broadcast`) gets a **Wake** button on its installation's page while it is not known to be online. Every connected agent
  that announces `wake-on-lan-v1` sends the magic packet. See [Wake-on-LAN](docs/wake-on-lan.md).
- **Links on a guest**, from #200: `links: [{ label, url }]` in `guest.yaml` shows buttons on the guest's page and its
  Inventory details, beside Open in Proxmox. They are display metadata: changing them runs nothing and nothing probes them.
- **Service groups**, from #199: `group: { id, name }` in `service.yaml` gathers services into one section of the Services
  page, across guests and domains.
- **Purge unused secrets**, from #202: the Variables page has an Options menu whose **Purge** lists and deletes every secret
  nothing uses, and then says what went and what was kept, and why. It is `POST /api/variables/purge`, which applies the
  checks of deleting one key.

Upgrading: one migration, `GuestReports`, which adds two columns to the guests' configuration, runs on start. Stop the
old backend before starting the new one: only one server may own the database. The agent contract grows and stays
compatible: update the backend first; older agents keep working. Wake-on-LAN needs agents at 0.11.0, and a workflow that
declares `reports` or `peers` needs the new backend and the Ansible image of this release
(`ansible-2.21.5-55176118cb4a`), whose callback passes `octopushy_reports` on.

New in 0.10.1:

- The Notifications page, at `/notifications`, from #197: it lists every notification kept — they are deleted after 31
  days — newest first and grouped by day, with filters that keep runs, uptime or agents, only the unread, or those whose
  title or text holds what you type, and a check that goes down twice or more among them folded into one line. **Mark
  all read** marks everything read in this browser, and **Load older** fetches the next page. The bell links to it and
  shares its read state, and the webhook settings move to `/notifications/webhook`, which the page links to.
- `GET /api/notifications` grows, compatibly, from #197: `limit` sets how many a page holds, from 1 to 200 (fifty by
  default), `before` and `after` bound the ids, `kind`, repeated for more than one, keeps those kinds, and `q` keeps
  those whose title or body holds the text. The answer's `nextBefore` is the `before` for the next page, or null on the
  last, and each item also carries its run's number, its resource's address and its agent's name, each null once that
  row is gone.

No migration and no agent contract change: stop the old backend before starting the new one; agents need no update.

New in 0.10.0:

- Guests that were not made by Octopushy, and guests that moved:
  - **Attach** a VM that already exists, from #151: the installation page offers **Attach** on each
    unmanaged VM, and the wizard writes a guest with `machine: attached`. Its attach run verifies the
    VM, turns its protection on with the privileged token and binds the guest, and its approval is the
    attaching person's decision. An attached guest is never provisioned or retired, only set up and
    served.
  - **Detach** a guest, from #150: **Detach** removes its folder in one commit, and the sync forgets the
    guest — its binding, reservation, OpenTofu state and Octopushy's keys for it are deleted, its runs
    cancelled — and nothing is sent to Proxmox. Runs stay on record, and the guest shows as detached, by
    whom and when.
  - A bound VM is moved between the hosts of its cluster by a plan that migrates it, from #148, and a
    VM moved in Proxmox shows **Accept placement** on its guest's page. A plan that would replace a VM
    to move it is refused, with how to migrate it instead.
  - A plan that would create again the machine a guest is bound to waits for a person whatever the
    policy says, from #147, so a VM deleted outside Octopushy is not quietly replaced by an empty one.
    A guest whose bound VM is gone or moved says so on its page and in the inventory.
  - A quorate cluster may be deployed to while one of its nodes is off, from #149.
- The run page is a digest, from #152: a verdict card of how the run ended or where it stands, then
  one line per kind of change and one row per step, each opening in place, a failed one open with its
  error and log. It also lists each service's image at the run's commit and at the commit last
  applied, so an image bump is visible before approval.
- [Notifications](docs/notifications.md), from #153 and #168: the bell lists what turned, failed or
  waits for approval, a pop-up tells each one while the page is open, and one signed webhook can post
  them to a receiver you choose.
- Agent updates are safe to leave unattended, from #189: an update is held until the agent is idle and
  no change that may restart it is still settling, one that cannot be done fails with its reason, and
  the Agents page records the agent's previous version and offers **Revert** to it.
- An agent says why it cannot take work, from #166: a missing executor comes with its reason, its
  executors are probed again while it runs and a change is reported without reconnecting, and its free
  disk and cache sizes show on the Agents page.
- Why a run ended or waits is recorded, from #170, not read back out of message wording, and a run's
  approval is decided by the decider its kind names, from #165; a kind without one is refused.
- The steps that are safe to repeat are retried, from #154: a Proxmox read, `tofu init` and an image
  pull are tried up to three times with the reason in the attempt log, and an image is pulled in its
  own step before the tool first runs, so a registry failure fails the pull and not the run.
- Sessions are hardened, from #160: signing out ends the account's session in every browser, a
  session ends seven days after signing in (`Octopushy:Sessions:AbsoluteLifetimeDays`) however often it
  is renewed, and the session-signing key ring is encrypted under the KEK — existing cookies stay
  valid. From #155: the OpenAPI document requires a session, sign-in is limited per user name, and a
  forwarded address is trusted only from the proxy's network. From #159: repository content and agent
  logs the server accepts are limited in size.
- The local runtime runs each tool as a user of its own, from #191, and cleans up after itself, from
  #162: leftover tool containers are removed at startup, tool processes are limited, and the runtime's
  environment stays off the tool. The top findings of the November security review are closed, from
  #193.
- Under the hood, from #158, #161, #173, #164 and #156: an attempt is marked changing only when its
  change starts, waiting runs advance when something is saved and once a minute otherwise, an
  assignment the server never began to write is put back rather than lost, attempt logs are sought
  through an index of line offsets, and the polled run lists load only what their summary shows.

Upgrading: nine migrations (`GuestDetachment`, `GuestAttachment`, `Notifications`, `SessionStamps`,
`DropAttemptLogLines`, `AgentUnavailable`, `NotificationWebhook`, `RunReasonsAndIssueSources` and
`AgentUpdateRevert`) run on start. Stop the old backend before starting the new one: only one server
may own the database. The agent contract grows and stays compatible: update the backend first; older
agents keep working, and missing-executor reasons, executor re-probes and free-disk figures need
agents at 0.10.0.

New in 0.9.5:

- The fixes the November backend and agent review named must-haves, from #140 to #145 (roadmap #137):
  - A push to the lab repository no longer holds the engine lock, from #145: runs advance, agents' results are recorded
    and the Changes page answers while Git waits on the network. A push a request starts stops after
    `Octopushy__RepositoryEditor__PushTimeoutSeconds` (90) and says so.
  - The workflows repository is fetched only from a source an operator confirmed, from #144: a commit that names a new
    URL or credential key shows **Waiting for trust** on the Repository page until a signed-in operator confirms it.
    Repository-declared absolute paths and `file://` sources are refused unless `Octopushy__AllowLocalWorkflowSources`
    is set. See [ADR 0009](docs/adr/0009-workflows-source-trust.md).
  - Heartbeats and log batches never wait for the engine lock, a second server on the same database refuses to start,
    four run-handling races are closed, and one failing run, attempt or agent message no longer stops the others, from
    #143.
  - On the agent, from #142: a result too large for the channel is cut down before it is queued, tool-written files are
    read without following links, the local runtime runs one attempt at a time, OpenTofu steps take `timeoutMinutes`
    and stop gracefully with their state saved, and **Force stop** ends the tool on an agent that advertises
    `forced-mutation-stop-v1`.
  - Run history, from #141: parent links are enforced, finished runs older than 180 days beyond the newest 50 per
    resource are pruned with their logs and artifacts (history that is still read is kept), and `/api/health` returns
    503 when the engine has stopped ticking or the database is unreachable.
  - From #140: nine smaller review fixes, among them that a commit can no longer make the server send a `system/` key,
    or any credential over `http://`, to a workflows repository; and `AGENTS.md`.
- **Force delete** an offline installation and the data Octopushy stored for it, from #139, once its definitions are
  removed and synced, without contacting Proxmox.
- Cookie-authenticated writes from another origin are refused, from #138. A script that signs in with a cookie must
  send an `Origin` header matching the server.

Upgrading: two migrations (`RunHistoryIntegrity`, which first deletes orphaned history rows, and
`WorkflowSourceTrust`) run on start. Stop the old backend before starting the new one: only one server may own the
database, so overlapping rolling updates fail. A lab that names an external workflows repository waits for trust until
an operator confirms it once on the Repository page. The agent contract grows and stays compatible: update the backend
first; older agents keep working, and Force stop and OpenTofu time limits need agents at 0.9.5.

New in 0.9.4:

- The guest, service and installation pages, from #89, read the definition and no longer open on its YAML. A strip of
  figures sits under the title, then the definition as sections of labelled values with the author's comments as notes.
  **View YAML** in the header opens the file, and each section opens it at its own lines; a definition that cannot be
  read that way, or has an error, still shows as YAML. A run that waits for approval shows on the page of its guest or
  service with the same change tiles and the same Approve and Reject as the run's page, and the installation page lists
  its guests' runs that wait or failed.
- A value that is not what was last applied is marked, from #91, with what it was ("Last applied: 4 GiB") or "Not in the
  last apply", and the sheet counts them. A guest compares placement, hardware and network with its last provision and
  inputs, secrets and access with its last configure run; a service compares inputs and secrets with its last deploy.
  `GET /api/guests/{id}`, its `configuration` and `GET /api/services/{id}` gain `appliedDefinitionText`, the file at the
  applied commit, null when that is the commit shown.
- Variable versions, from #88: `GET /api/variables` returns `newerVersion`, the newest version after the active one
  that is not revoked, and the page marks a key **Newer vN** only for that. A version that is not active can be
  deleted once nothing holds it, with `DELETE /api/variables/versions`, and its number is never given again.
  `POST /api/variables/versions/reveal` reads one version's value, logged, and the Versions tab compares it line by
  line with another. See [credential lifecycle](docs/credential-lifecycle.md).
- The Images workflow, from #87, publishes only for a `v<version>` tag, not for every push to main; a run started by
  hand still publishes the branch and sha tags.
- The backend builds with the newest .NET 10 SDK installed, from #90, where `global.json` pinned one patch.

No migration, and the agent contract does not change: upgrade in any order.

New in 0.9.3:

- A `tcp://host:port` service link, from #82: for a service that does not speak HTTP, such as a database. An agent
  that announces the new `uptime-tcp-v1` capability opens a connection from its own process and closes it at once,
  sending nothing; up means it opened. Older agents are never asked, so the check stays pending until an updated one
  connects. The Inventory shows and checks such a link and never offers to open it.
  See [uptime](docs/uptime.md) and [ADR 0008](docs/adr/0008-tcp-links.md).
- A Services page, from #83, at `/services`: every service link grouped by the domain of its host, as a list with
  uptime or as icon tiles. Octopushy ships no icons and serves each service's own: a picture uploaded for it and kept
  in the database, else a file of the icons directory chosen for it or named after it, else its first letter. The
  directory is `icons` under the data directory, or `Octopushy__Icons__Directory`; `deploy/compose.yaml` has a
  commented read-only mount for it. See [service icons](docs/service-icons.md).
- The Inventory page, from #84, shows a path bar and one list beside the details when it is narrow, and the list
  above them under 36rem. The frame measures its own width, so the sidebar no longer throws the switch off.
- A rebuilt Variables page, from #85: folders, the entries of a folder and the open entry as three panes that become
  a drawer and then one pane as the room shrinks, with the open entry in the address. Modify and Update save the next
  version as active at once, with an optional note, or as a candidate; a value of several lines gets an editor with
  line numbers. `PUT /api/variables` takes a `note` and an expected current version and answers 409, writing nothing,
  when it does not match; an entry of `GET /api/variables` gains the line count of its active value. The page asks
  before a link, a reload or a closed tab drops a draft.

Upgrade the backend first: it applies the `ServiceIcons` migration, which adds the `service_icons` table. The agent
contract gains only the `uptime-tcp-v1` capability and `tcp` probe protocol, so agents keep working; update them to
check `tcp://` links.

New in 0.9.2:

- A rebuilt Overview page, from #78: five tiles for guests (a ring with a legend that opens the inventory on those
  statuses), what needs you (failed runs and repository problems), recent runs, uptime over 30 days by kind, and
  agents that are missing or have an update. `GET /api/overview` gains `failed`, the last run of each guest and
  service the inventory shows as failed, and `week`, the runs of the last 7 days counted by status.
- The Runs page, from #79: "Approve all N" in the Waiting for you header approves each shown run with its own plan
  fingerprint; a refusal does not stop the rest, and the dialog names the runs that were not approved. Earlier shows
  the 50 newest finished runs and says when more were cut. Selects draw their own chevron in both themes.

No agent contract or database change: upgrade the backend; agents need no update.

New in 0.9.1:

- [Uptime](docs/uptime.md#who-checks) checks go to the agents that reach their target, from #76. A check went to one
  agent, the first by name, and whatever it answered was recorded, so an agent with no route to a guest marked it
  down for good. Each check now keeps a pool of the agents that reached its target in the last day and asks them
  first; an agent that cannot connect, does not answer or cannot check passes the check to the next one. Down is
  recorded only when every connected agent failed and one that used to reach the target is among them, or when no
  agent has reached it at all. The pool is kept in memory and learned again after the server restarts.

No agent contract or database change: upgrade the backend; agents need no update.

New in 0.9.0:

- [Interfaces bound per installation](docs/workflows.md#interfaces), from #74. A binding is a file,
  `labs/<lab>/interfaces/<slot>/<name>.yaml`, with `inputs` and `secrets`; an installation names one per slot
  (`interfaces: { dns: moraband }`), and a service stage of an Ansible workflow declares the slot it fills
  (`interface: dns`). That stage gets the binding's inputs as an extra var named after the slot and its secrets as extra
  vars, and is not run on an installation that binds no such slot. The workflows repository's
  `interfaces/<slot>.schema.json` validates a binding. See [ADR 0006](docs/adr/0006-interfaces-bound-per-installation.md).
- [Uptime](docs/uptime.md), from #72. Every minute an agent checks each trusted installation's Proxmox API, each active
  guest's SSH and each service link, and the server keeps the current state and quarter hours for 30 days:
  `GET /api/uptime` returns 24h, 7d and 30d percentages. A service lists its `links` in `service.yaml`; they are shown and
  checked, and are not part of its hash, so changing them runs nothing. Nothing is checked while no connected agent
  announces the new `uptime-v1` capability.
- **Update an agent from Agents**, from #73. An agent on a guest that sets `inputs.worker_agent_version` gets
  **Update to `<version>`**, or **Update all**: the server commits the guest's new version, approves the change's setup,
  and pauses the agent until it is back on that version. One at a time, the rest queued, and a failure empties the queue.
  See [Updating an agent from Agents](docs/worker-routing.md#updating-an-agent-from-agents). `POST /api/agents/{id}/update`,
  `POST /api/agents/update` and `DELETE /api/agents/{id}/update`. Enrollment tokens no longer need labels.
- A new web interface, from #69 to #73: the sidebar in named groups with the logo blue as the accent and no top bar,
  **Runs** as an inbox (waiting for you, in progress, earlier) with each run's steps and Approve, Reject and Cancel from
  the list, **Repository** as tabs beside a settings column, **Inventory** as columns with uptime and service links, and
  **Agents** as a list whose rows open in place.

Upgrade the backend first, then the agents. The agent contract gained an `http` probe protocol and the `uptime-v1`
capability, which only uptime checks use, so 0.8 agents keep working but are not asked to check anything. The database
gains the `uptime_checks` and `uptime_buckets` tables and the update columns of `agents`. Validate a lab that uses
interfaces or service links with the 0.9.0 validator; older ones refuse them.

New in 0.8.1:

- An agent never configures its own guest, from #67. A worker's agent could take its own guest's setup, which then
  waited on itself: a new agent version restarts the agent, and the stop waits for that setup, until the agent is
  killed after 30 minutes and the run is uncertain. The server now keeps the address each agent connects from, and
  never gives an agent a step whose guest SSH address is that address. IP addresses only: behind NAT, or for a guest
  reached by name, give the guest `execution.agentLabels` that only another agent has. See
  [worker routing](docs/worker-routing.md#an-agent-never-configures-its-own-guest).
- **Force stop** on a run whose change is in progress, `POST /api/runs/{id}/force-stop`, for an agent that will never
  report. The agent is asked to cancel, without waiting for it, and the change becomes uncertain, as when its lease
  runs out: a later result still settles it, and otherwise the run is closed after checking the guest.

No agent contract or database change: upgrade the backend; agents need no update.

New in 0.8.0:

- [Built templates](docs/built-templates.md), from #65. A template may name a Nix flake output of the workflows
  repository, `source.build: { workflow, output, lock }`, instead of an image URL. Any connected agent that advertises
  the new `nix` executor builds it, with no labels: a build touches no installation and carries no secrets. The agent
  streams the image to the server, which keeps it by SHA-256 under `Octopushy:Images` (`KeepUnreferenced` 1,
  `MaxBytes` 10 GiB) and never deletes one the newest revision or an unfinished run needs. A guest on a built template
  waits for its image; its plan and apply then fetch it into `.octopushy-images/` of the OpenTofu root, and the
  workflow's module uploads it to Proxmox inside the approved apply. `GET /api/templates` shows each build, and
  `POST /api/templates/{id}/build` retries a failed one.
- The agent image carries Nix. An agent advertises `nix` only with the local tool runtime, a writable `/nix` and
  20 GiB free (`OCTOPUSHY_NIX_MIN_FREE_GB`); its store is a cache, trimmed to `OCTOPUSHY_NIX_STORE_MAX_GB` (40).

Upgrade the backend first, then the agents: the agent contract gained `UploadImage` and `DownloadImage`, which only
builds use, so 0.7 agents keep working and never build. A worker whose container root is read-only needs a volume at
`/nix` to build: octopushy-lab's octopushy-worker 1.5 and octopushy-worker-lxc 1.2 mount one. The database gains the
`image_builds` table. Validate a lab with a built template with the 0.8.0 validator; older ones refuse its guests.

New in 0.7.3:

- [Secret values can be revealed](docs/credential-lifecycle.md) under Variables, from #63. Each secret row has a
  Reveal button, with Hide and Copy once shown, and Reveal all / Hide all reveal or conceal every secret listed: the
  folder, the search results or all keys. A revealed value stays on the page until you leave it or the key gets a new
  version. `POST /api/variables/reveal` returns each key's active value, or none for a revoked or never-promoted
  version, refuses `system/` keys, and the server logs who revealed which keys.
- A declared outcome can say [`promote: false`](docs/workflows.md), from #62, only with `result: succeeded`. The run
  succeeds and leaves what was applied as it was, so a pending recipe change stays pending and `setup` still runs it.
- `just mock` serves the web app against a [mock API](frontend/mock/README.md), from #60, with no backend, database or
  agent.

Upgrade the backend and frontend to 0.7.3. The agent did not change, so 0.7.2 agents keep working. The workflow schema
gained `promote`, so validate a lab that uses it with the 0.7.3 validator; the 0.7.2 validator refuses it.

New in 0.7.2:

- An approval shows what it changes, from #59. The approval step opens with a row of tiles, one per kind of change
  (Disk scsi0 32 → 64 GiB, Memory 4 → 8 GiB, Tags +agents, Resources +1 ~1, Prepared 2 changed), each opening its
  old → new values under the tiles. For a Proxmox VM, the agent reports the old and new values of a short
  [allowlist](contracts/agent/v1/executors.md) of plan attributes (CPU cores and sockets, memory, disk sizes, tags,
  network bridges). A value the plan marks sensitive is shown only as "sensitive", and nothing else from the plan
  leaves the agent. A configure run compares its prepared values with what the guest's last successful run
  prepared, taken when the run is created.

Upgrade the backend, frontend and agents to 0.7.2. A 0.7.1 agent keeps working with a 0.7.2 backend, but its plans
carry no VM values, so the approval shows only the Resources tile for them. The offline validator at 0.7.1 keeps
working, and no workflow or guest schema changed.

New in 0.7.1:

- [A container's protection is lifted to change it in place](docs/safety-boundary.md), from #57. Proxmox refuses any
  change to a protected container's disks, even growing its root disk, so an approved provision plan that updated a
  container in place failed at apply with `protection mode enabled`. Such a plan now lifts the protection of the guest's
  own container right before the apply and puts it back once the run is done, whether the apply finished or not. VMs
  and plans that replace or delete a machine are unchanged.
- [Run again](docs/workflows.md), from #56. A failed run's page offers **Run again**, which starts a new run of the
  same work at the latest revision, under its own approval.
- Release images are published only as `<component>-<version>`, from #55, without `-latest` or `-sha-<commit>` aliases.
  Builds of `main` keep their `-main` and `-sha-<commit>` tags.

Only the backend and frontend changed: upgrade them to 0.7.1. Agents and the offline validator at 0.7.0 keep working, and
no workflow or guest schema changed.

New in 0.7.0:

- [Per-action approval](docs/workflows.md#guest), from #52. A workflow action can set `approval`, and a
  guest can override it with `policy.actions.<action>.approval`. The guest override wins, then the workflow action,
  then the guest's usual approval. This applies to actions started by a commit, a schedule or a person. Destructive
  approval still follows the guest unless separately set. These additions change the workflow and guest schemas:
  upgrade the server and offline validator to 0.7.0 before using them. Older servers and validators reject the new
  fields, so workflows that use `approval` need this release.
- [Worker routing by reachability](docs/worker-routing.md), from #53. The controller probes agents for access to a
  step's Proxmox API, snippet host or guest SSH endpoint, from the agent process or the step's tool runtime as needed.
  It assigns network-dependent work only with fresh positive evidence. **Upgrade the server first, then agents to
  0.7.0 at each site.** Network-dependent work waits on older agents with `update the agent to report reachability`.
  Check **Agents** and the step's waiting reason after upgrading. Container tool runtimes need a network that reaches
  their targets, plus `/bin/sh` and `python3` or `nc` in the tool image. Probes do not support proxies; proxy variables
  in the step's environment or tool container make that context unsupported and its work waits. Location-only labels
  can be removed after agents report reachability; keep labels that restrict access to credentials. See
  [upgrading](docs/worker-routing.md#upgrading) and [how an agent probes](docs/worker-routing.md#how-a-probe-connects).

New in 0.6.2:

- [Store keys](docs/workflows.md#store-keys) follow the lab repository's hierarchy. The deploy wizard generates a guest's
  secrets at `proxmox/<installation>/<guest>/<secret>` and a service's at `proxmox/<installation>/<guest>/<service>/<secret>`,
  in place of `guests/<lab>/…` and `services/<lab>/…`, and suggests `proxmox/<installation>/<guest>/host-key` for a host key.
  Keys generated before keep working, since definitions name them.
- A key under **Variables** can be deleted once nothing needs it, even after runs used it. Its values go, the record of
  which attempt received which version stays, and a key set again continues its version numbers. What attempts report
  is checked for secrets as it is stored. It adds the `DeletedStoreKeys` and `AttemptResultReceipts` migrations
  ([deleting a key](docs/credential-lifecycle.md)).

## Direction

Octopushy is becoming an engine only. Workflows live in their own repository,
`jcarcaboso/octopushy-lab`, where each whole workflow is versioned `M.m` and released by tags; `homelab-config` holds only
data, and names that repository in its `octopushy.yaml`; and every change made in the UI becomes a commit. The plan and its
phases are in [workflows migration](docs/workflows-migration.md).

Service workflows, the NixOS modules and their tests live in `jcarcaboso/octopushy-lab`.

## Layout

| Path | What |
|---|---|
| [`backend/`](backend) | ASP.NET Core (.NET 10): REST API, agent channel (gRPC over mutual TLS), orchestrator, Git, variable store |
| [`frontend/`](frontend) | Vite + React + TypeScript, served by Caddy, which forwards `/api` to the backend |
| [`agent/`](agent) | Rust: the `octopushy` binary (agent mode) and Octopushy's own Proxmox API library |
| [`contracts/`](contracts) | What the parts share: the agent protocol, executor inputs and outputs, JSON Schemas for definitions, the OpenAPI document |
| [`examples/lab/`](examples/lab) | An example lab repository, with two workflows: `proxmox-vm` (the machine only) and `machine-tools` (the machine, set up by `modules/ansible/machine-tools`) |
| [`tests/`](tests) | End-to-end harnesses and offline checks |
| [`deploy/`](deploy) | Compose project for the control host, and the Proxmox LXC installer |
| [`docs/`](docs) | Design notes, ADRs and operating guides |

## Development

Requirements: a .NET **10** SDK (`global.json` takes the newest 10.0 SDK installed),
Rust (the toolchain in `agent/rust-toolchain.toml`, with rustfmt and clippy), Node 24,
pnpm (version pinned in `frontend/package.json`), Python 3, Bash, podman, Git,
and [just](https://just.systems). The Rust workspace's declared MSRV remains 1.88.
Install frontend dependencies with `pnpm --dir frontend install --frozen-lockfile`.

```sh
just dev-db        # PostgreSQL in rootless podman on 127.0.0.1:55432
just backend       # API on 127.0.0.1:8080, agent endpoint on :8443
just frontend      # http://127.0.0.1:5173
```

On first start the backend writes a one-time setup code to `.dev/server/setup-code`;
the web interface asks for it to create the account. Then:

1. Under **System**, on its **Repository** tab, point Octopushy at a lab repository (a local path works; copy
   `examples/lab` into a Git repository to start).
2. In the **Vault**, set the store keys the definitions reference, such as the
   distinct read-only and privileged Proxmox API tokens
   ([credential roles](docs/proxmox-credentials.md), [credential lifecycle](docs/credential-lifecycle.md)).
3. On the **Agents** tab of **System**, create an enrollment token, then
   `just agent-enroll <token>` and `just agent`.

`just test` runs the disposable backend, Rust, frontend and offline Python suites.
Backend integration tests need a Docker-compatible API (Docker, or a Podman API
socket via `DOCKER_HOST`); Testcontainers creates its own PostgreSQL container and
each test creates a fresh database. They do **not** use `just dev-db`.
`just e2e` runs the separate end-to-end test: the backend and a real agent provision
and retire a test guest with OpenTofu, against a mock Proxmox API. `just e2e-ansible`
and `just e2e-pipelines` do the same for guest setup and service pipelines.
`just demo` leaves that setup running at http://127.0.0.1:5174 (user `demo`, password
`octopushy-demo`) with manual approval, to try the web interface without a Proxmox
installation. `just openapi` regenerates the OpenAPI document and the frontend's client
after an API change. `just validate <dir>` checks a lab repository offline, the way the server reads it, with the
workflows its `octopushy.yaml` names or `--workflows <git url|path>`, and fails on any error; `--workflows-only <dir>`
checks a workflows repository alone. The same validator is published as the `validate-<version>` image, for the CI of
both repositories ([validating offline](docs/workflows.md#validating-offline)). `just proxmox-e2e` runs the [real Proxmox end-to-end test](tests/proxmox/README.md).

### CI

[`.github/workflows/checks.yml`](.github/workflows/checks.yml) runs on pushes to `main` and
on every pull request. It runs the backend tests; locked Rust tests, formatting and clippy;
frozen pnpm tests, typecheck, lint and build; the offline Python checks and shell syntax;
and drift checks for the OpenAPI document and the typed client. It also runs `cargo audit`,
`pnpm audit` and an audited NuGet restore that fails on findings. `just test` and `just check`
run the same checks locally.

CI uses disposable hosted runners, read-only repository permissions, and no secrets.
It never runs `dev-db`, `demo`, the mock end-to-end harness, or the opt-in real Proxmox
harnesses.

## Deployment

`just images <version>` builds the backend, frontend, agent and validator images by hand, and
[`deploy/`](deploy/README.md) runs them with PostgreSQL on one host. GitHub Actions
publishes them to Docker Hub for `main` and every `v<version>` tag;
[`deploy/proxmox/`](deploy/proxmox/README.md) installs those in a Proxmox LXC container
with one command, with an internal agent to start with, and updates it with a snapshot
to roll back to.
