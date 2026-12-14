# Workflows and the lab repository

**Decided November 3, 2026.** This page is the format of the lab repository and of the workflows its guests and services
name. It replaces the earlier lab repository proposal and the pipelines design, which described recipes: a recipe was one
stage, named by a guest's `provision` and `setup` and by a service's `pipeline.yaml`. A **workflow** is everything needed
to manage one kind of thing from start to end, with one version for all of it. The plan behind it is
[workflows-migration.md](workflows-migration.md).

The owner's rule of November 2 still holds: **Octopushy provides the infra to define the lab and run the operations defined.
It holds nothing service-specific.** No code in `backend/src`, `agent/crates`, `contracts` or `frontend/src` names a service or
a kind of service. What a service is, and what is on a VM, lives in the repository, as workflows.

**What exists today:** workflows come either from a separate workflows repository, released by tags, so the lab repository
holds only data ([workflows from their own repository](#workflows-from-their-own-repository)), or, mainly for development and
tests, from the lab repository itself, in `workflows/` ("local workflows"). The offline validator reads both the way the server
does. Anything marked **Later** is the agreed design, not built. Its fields are refused, not ignored.

## What the repository holds

**Credential boundary:** each Proxmox installation's credentials go only to the endpoints an operator
[trusted](installation-trust.md) for it. A new installation, or a new endpoint for one, waits for that trust; other changes
run as soon as they are synced. This is separate from the per-resource apply policy described below, and cannot be enabled
or weakened by a setting in the lab repository.

The lab repository is the desired configuration Octopushy reads. It is separate from Octopushy's own source code and holds
two kinds of files:

- **Definitions:** Octopushy's own YAML files. They name resources, connect them to each other and to workflows, and set
  policy. Octopushy's forms edit only these.
- **Tool-native files:** OpenTofu, Ansible and anything else a workflow runs. Octopushy references and runs them but does
  not own them (section 5 of the [architecture agreement](architecture-agreement.md)).

| Where | What |
|---|---|
| Lab repository | Definitions, workflows, shared modules, policies, variable-store key references |
| Octopushy backend (PostgreSQL) | Variable-store values, provider routing, agent enrollments and labels, drafts, runs, attempts, evidence, approvals, the definition snapshot |
| Octopushy backend (PostgreSQL), its built-in state | Infrastructure state ([OpenTofu state](opentofu-state.md)) |

## Layout

```text
lab-repo/
├── octopushy.yaml                          # repository settings and defaults
├── labs/
│   └── home/
│       ├── lab.yaml                        # policy, windows, time zone, agent labels
│       └── proxmox/
│           └── korriban/                   # a standalone host or a cluster
│               ├── installation.yaml
│               └── guests/
│                   └── krb-app-01/
│                       ├── guest.yaml      # all of the VM's configuration, and the workflow it uses
│                       ├── motd            # optional files for this VM, read through guest_directory
│                       └── services/
│                           └── web/
│                               ├── service.yaml
│                               └── site.conf
├── templates/fedora-44/template.yaml       # base images: data, an image URL and its checksum
├── workflows/                              # local workflows only; otherwise in the workflows repository
│   ├── machine-tools/
│   │   ├── workflow.yaml                   # version, stages, actions, outcomes
│   │   └── inputs.schema.json              # its inputs, which are also its form
│   └── web/…
└── modules/                                # shared tool-native code, used by workflows; likewise
    ├── opentofu/proxmox-vm/
    └── ansible/machine-tools/
```

With a [workflows repository](#workflows-from-their-own-repository), `workflows/` and `modules/` live there, with the same
layout, and the lab repository has neither.

## Rules

1. **The folders are the tree.** A lab holds its Proxmox installations, an installation its guests, a guest its services.
   Each resource has one folder; the folder name is its id, unique among its siblings. Its address is the path of ids, such
   as `home/korriban/krb-app-01/web`. One repository can hold several labs.
2. **Guests sit under the installation, not the host.** In a cluster, VMIDs are shared and a VM can migrate between hosts,
   so the host is a field in `guest.yaml`. Moving a VM within a cluster changes that field, not its folder: the guest's
   provision plan migrates it, when its module sets `migrate = true` as the example does, once a person approves it, and a
   plan that would replace it to move it is refused. A VM moved in Proxmox is shown as moved on its guest, and **Accept placement** writes the host
   it is on. For a standalone installation, the installation is the host.
3. **A guest's folder holds all of its configuration:** `guest.yaml` with placement, hardware, network, its workflow and
   that workflow's inputs, access, and policy, plus files of its own and its services. Reading that one file tells
   everything about the VM.
4. **Moving a folder creates a new resource.** Moving a guest to another installation means a new VMID; moving a service to
   another guest means a new instance whose data has to move too. Octopushy treats the new folder as a new resource and the
   old address as missing. A rename in place is declared with `renamedFrom: <old id>`.
5. **Everything outside the tree is a reference:** templates and workflows. The dashboard shows the tree and these
   references together, and search finds any resource by name, address, or reference.
6. **Services are standalone.** A service folder belongs to one guest and holds that instance's `service.yaml` and any files
   of its own. The same application on two guests is two independent folders, each with its own status, approval and
   failures. The code they run is shared, as a workflow.
7. **Settings flow down the tree.** The approval and destructive settings, maintenance windows, and agent labels set on a
   lab apply to everything below it; an installation, guest, or service can override them, and the nearest setting wins. A
   service with no `policy` takes what its guest resolves to. Approval is per resource: approving a VM change never approves
   its services, and a service gets [one approval covering all its stages](#one-approval-first). VM configuration does not
   inherit (rule 3).
8. **Tool-native files** sit in a workflow's folder or under `modules/` when shared. A guest's or service's own files sit in
   its folder. Paths in a workflow are relative to its `workflow.yaml`, and [are checked](#paths).
9. **Secrets are references.** A definition writes non-secret values directly and refers to variable-store entries as
   `{ store: <key> }`, optionally with an exact version as `{ store: <key>, version: 2 }`. It never contains a secret value
   or names a secret provider.
10. **Removal is reviewed.** There are two ways to remove a guest:
    - Set `lifecycle: retired`. This keeps the definition in Git while the guest is removed.
    - **Delete the guest's folder.** Octopushy reports the guest as missing and proposes a retire run. That run is built
      from the revision the guest was last applied from, so it destroys what that definition created. It follows that
      definition's approval and `destructive` policy. **Plan removal** on the guest page proposes it again after it was
      cancelled. Restoring the folder cancels a removal that has not started changing anything.

    Either way, the history is kept. *Decided October 28, 2026.*

    **Detach** stops managing a guest and keeps its machine. **Detach** on the guest page deletes its folder in one commit,
    as **Remove** does, and no retire run follows: Octopushy forgets the guest. Its binding, OpenTofu state and Octopushy's
    keys for it are deleted, nothing is sent to Proxmox, and its runs stay on record. The machine keeps running with its
    protection, and the installation lists it as one Octopushy does not manage. A guest whose folder was deleted in Git
    offers **Detach instead** of its removal, typed to confirm, while no change of it may be under way. A detach that has to
    wait for such a change, of the guest or one of its services, waits and is tried again at each sync; the latest change that
    deleted the folder, a removal or a detach, decides, so it never turns into a removal. Octopushy's login key
    stays in the machine's `authorized_keys`, and its private half is deleted.

    **Attach** brings a VM Octopushy did not create under its setup and services. On a node's panel and page, in Advanced, each unmanaged
    VM offers **Attach**, which opens the wizard set to that VM: its VMID, its host, and a name from Proxmox. The guest is
    written with `machine: attached`, and its setup logs in with `access.sshKey` and pins `access.hostKey`, both required,
    since Octopushy made no key for it. Once synced, **Attach** on the guest's page starts an attach run, recorded as that
    person's decision: it verifies the VM at that VMID, on that host, of that kind, turns its protection on, and binds the
    guest to it. An attached guest never has a provision or retire run: nothing plans, replaces or deletes its machine.
    So it may leave out `hardware` and `network` even when its workflow's inputs schema lists them in its top-level
    `required`; what it does write is still checked against that schema. Retiring it, or deleting its folder, detaches it. A guest that was attached stays
    `machine: attached`.

    If the entire server has been removed from Git and is offline or permanently gone, use **Force delete server** from the
    menu of its node's panel or page after syncing the repository. Type the installation address to confirm.
    This forgets the entire installation, including every node of a cluster, its guests and services, run history,
    observations, uptime history, OpenTofu state and Octopushy-managed keys. It does not destroy infrastructure or require
    the server to answer. User variables, shared credentials and repository revision history stay. An active apply must
    finish, lose its lease or be force stopped first; an unsettled repository change must also be settled.
11. **Deletes have their own setting,** `policy.destructive`: `manual` or `automatic`. When it is not set, it takes the
    resource's approval setting, so a manual resource never deletes without approval. Setting `destructive: manual` on an
    automatic resource holds back only its deletes. Destructive means deleting a guest, data such as disks or volumes, or a
    playbook the workflow declares `destructive: true`. Recreating a resource counts as a deployment and follows the
    approval setting; the preview still shows it as a recreate. Octopushy decides what a change does from the preview, such
    as an OpenTofu plan's delete and replace actions, not from the edit. Retiring a guest removes its services with it.

    **A VM is the exception, because recreating one wipes its disks.** A provision plan that replaces or deletes a Proxmox
    VM waits for approval unless `destructive: automatic` is written down somewhere: inheriting it from an automatic approval
    is not enough. Two things happen without a person:
    - With `destructive: automatic` set explicitly, the plan goes ahead, as a retire would.
    - A VM that never finished its first apply recovers on its own, even with `destructive: manual`. OpenTofu must be
      replacing it because it is tainted, that must be the only VM the plan removes, and Octopushy must never have applied
      or verified this guest. Otherwise it waits like any other VM, and the `approval` setting still applies.

    Once approved, Octopushy lifts the protection of the guest's own VM right before applying that plan, as a retire does,
    and the apply recreates the VM protected. It does so only when the plan's state names the guest's VMID on its host. A
    plan that keeps the VM never touches protection, and a preview never does. If the apply does not finish, the run puts
    protection back before it ends and says so, and planning again retries. A plan that deletes or replaces a VM other than
    the guest's own is refused: see the [safety boundary](safety-boundary.md). *Decided November 1, 2026.*
12. **Identity is stable.** A guest's address maps to its installation and VMID. Changing the VMID of an existing guest is
    refused as a possible new incarnation, and a new guest cannot claim a VMID that is already bound. A guest whose `vmid`
    is an observed VM Octopushy does not manage is invalid.
13. **Validation:** each kind has one JSON Schema in `contracts/schemas`, shared by the backend, the editor and the
    [validator](#validating-offline). The backend also checks that every reference resolves, VMIDs are unique per
    installation, and every store key enters the reference index.
14. **YAML, with a version in each file.** Every file starts with `schemaVersion`. YAML allows comments, and OpenTofu can
    read it with `yamldecode`. Form edits must keep comments and ordering.

## Workflows

A workflow is a folder, `workflows/<id>/`, with a `workflow.yaml` and the files it uses. It names what it manages, its
version, its inputs, and its stages: each stage is one executor run from one root. Its code may sit in its folder or be
shared under `modules/`.

### A workflow that manages a VM

```yaml
# workflows/machine-tools/workflow.yaml
schemaVersion: 1
version: "1.0"                    # M.m, quoted
manages: vm                       # vm | container | service
description: A Fedora VM, set up by Ansible with a set of tools.
inputs: inputs.schema.json        # validates { hardware, network, inputs } from the guest
ui: {}                            # optional hints for the form; see the form: ui hints
secrets: [machine_tools_token]    # what a guest has to provide in secrets or secretFiles
stages:
  - name: machine                 # the OpenTofu stage that makes the VM: always first
    executor: opentofu
    root: ../../modules/opentofu/proxmox-vm
    verify: proxmox               # the default; none skips verification through Proxmox
    hostKey: managed              # optional: the module installs the host key Octopushy generates
  - name: setup                   # at most one stage more: the Ansible stage that sets the VM up
    executor: ansible
    root: ../../modules/ansible/machine-tools
    playbook: configure.yml       # the action named setup, run whenever what it is built from changes
    prepare: prepare.yml          # runs on the agent, with no secrets, before approval
    timeoutMinutes: 180
    # destructive: false          # the default
actions:                          # what else can be run from the Ansible stage
  update-tools:
    stage: setup
    playbook: update-tools.yml
    prepare: prepare.yml
    destructive: false            # required: only the workflow can say
    approval: automatic           # optional: on every guest, whatever the guest's approval; see below
  update-system:
    stage: setup
    playbook: update-system.yml
    snapshot: applied             # what the last successful run prepared
    destructive: false
outcomes:
  deferred:                       # reported by a playbook with set_stats
    description: Work is active on the machine. Approving interrupts it.
    approve:
      vars: { machine_tools_allow_busy: true }
  up-to-date:                     # ends as succeeded, marking nothing applied
    description: Every tool is at the approved version, so nothing ran.
    result: succeeded
    promote: false
```

For `manages: vm`, and `manages: container` alike:

- **The first stage is the OpenTofu stage that makes the machine.** Provision and retire runs plan and apply it; `verify`
  belongs on it only, and so does `hostKey: managed`: its module installs, from a cloud-init snippet, the SSH host key
  Octopushy generates for each guest, so a guest on a host set up for snippet uploads needs no `access.hostKey`. That
  module then gets the guest's private host key as the sensitive variable `octopushy_host_key`, at plan only, and where
  to upload the snippet as `octopushy_snippets`. See [host key trust](guest-configuration.md#host-key-trust).
- **At most one stage follows, and it is an Ansible stage: the guest's setup.** Its `playbook` is the action named
  `setup`, which runs whenever the guest's inputs, secrets, access, the workflow, or the guest's files change. It is
  `destructive: false` unless the stage says otherwise. No declared action may be called `setup`.
- **`actions`** are the other playbooks of that stage, run by hand or on the guest's schedules. Each names its `stage`.
- **An action can set its own `approval`,** `automatic` or `manual`, for every guest that uses the workflow. It wins
  over the guest's approval settings, from `octopushy.yaml` down to the guest, and a guest's own
  [`policy.actions`](#guest) wins over it. It changes approval only: `destructive` applies as before. Unlike a guest's
  `policy.actions`, changing it is a change to the workflow like any other, so its guests run setup again when they move
  to the release that has it ([hashes](#hashes)). The setup stage's own action has none; a guest can still set one for
  `setup`. **Decided by the owner on November 8, 2026,** knowing what
  it means: a new release of a workflow, which a guest picks up within its major, can make an action run without a
  person on a guest under manual approval, and nothing in the lab repository shows it except the guest's page.
- **`secrets` and `outcomes`** need the Ansible stage. A workflow without one has neither.
- **What approving an outcome sets is the approver's.** A guest whose `inputs`, `secrets` or `secretFiles` name a var
  that one of its workflow's outcomes sets on approval is invalid, so no guest can skip that person.

### A workflow that manages a container

```yaml
# workflows/octopushy-worker-lxc/workflow.yaml
schemaVersion: 1
version: "1.0"
manages: container                # a guest of type: container names it
inputs: inputs.schema.json
secrets: [worker_enrollment_token]
stages:
  - name: machine                 # the OpenTofu stage that makes the container: always first
    executor: opentofu
    root: ../../modules/opentofu/proxmox-lxc
    verify: proxmox
  - name: setup                   # at most one stage more, over SSH as for a VM
    executor: ansible
    root: ../../modules/ansible/octopushy-agent
    playbook: configure.yml
```

`manages: container` has the rules of `manages: vm`, and the same runs: a provision or retire run plans and applies the first
stage, verifies the machine through Proxmox and binds the guest to it, and the setup stage and actions run over SSH. Only the
machine differs. Its OpenTofu stage makes a Proxmox container (`proxmox_virtual_environment_container`), and Octopushy checks
it, and lifts and restores its protection, through the `lxc` endpoints instead of the `qemu` ones. A guest's `type` must be
the workflow's `manages`: a `type: container` guest naming a `manages: vm` workflow is invalid, and so is the other way round,
each with an issue that says which to change.

What is different about a container:

- **Its addresses come from Proxmox,** which reads them from the container's network namespace. There is no guest agent.
- **Its SSH host key needs no person.** Proxmox generates a container's host keys when it creates it, and logs their
  fingerprints in the create task. The verify step of the run that created the container reads them there, and the setup
  stage is pinned to them, so a container Octopushy creates may leave out `access.hostKey`: see [the host key of a container](guest-configuration.md#the-host-key-of-a-container).
- **Its keys are set once.** The provider replaces a container whose `user_account` keys change, so a container module
  ignores later changes to them: see [SSH identity](guest-configuration.md#ssh-identity).
- **Protection is lifted for a change in place too.** Proxmox refuses to change a protected container's disks, even to
  grow its root disk, though it lets a VM's grow. So an approved plan that updates the guest's own container lifts its
  protection right before the apply, as a replacement does, and puts it back once the run is done, whether the apply
  finished or not. An update to a VM still never touches protection.
- **No guest agent exec.** Proxmox has no API to run a command in a container. Octopushy runs nothing through one for a
  VM either; anything on the machine is the setup stage's, over SSH.

`octopushy-lab`'s `proxmox-lxc` and `octopushy-worker-lxc` are the workflows, and `modules/opentofu/proxmox-lxc` the module.

### A workflow that manages a service

```yaml
# workflows/web/workflow.yaml
schemaVersion: 1
version: "1.2"
manages: service
inputs: inputs.schema.json        # validates { inputs } from the service
secrets: [web_password]
stages:
  - { name: expose, executor: opentofu, root: ../../modules/opentofu/web-rules }
  - { name: deploy, executor: ansible, root: ../../modules/ansible/web, playbook: deploy.yml, remove: remove.yml }
```

A service workflow has one stage or more, planned and previewed, approved once, then applied in order: see
[services and their runs](#services-and-their-runs). An Ansible stage runs on the guest's connection, and its action is
named after the stage. An optional `remove` playbook on an Ansible stage runs when the service is removed, in reverse
stage order, and is always treated as destructive. An OpenTofu stage has a state of its own, its inputs as variables,
and no credentials of any kind; on removal, it plans and applies a destroy.
A service offers Deploy only, so a service workflow has no `actions`, and an outcome a person approves is refused: that
would be a second approval, after something has changed. So is `promote: false`: a service is at its inputs once every
stage passes.

### Versions and references

**Decided by the owner on November 3, 2026: a version belongs to a whole workflow, and is `M.m`.**

- **A major version (`M`) is a breaking change:** an input that is removed, renamed, newly required or narrowed, or a change
  that would replace existing machines.
- **A minor version (`m`) does not break the flow.**
- **`version` is a quoted string.** Unquoted, YAML reads `2.10` as the number 2.1, so a number is refused with a message
  saying to quote it.

A guest or service names a workflow and a version:

| Reference | Resolves to |
|---|---|
| `fedora-vm@2` | the newest `2.x` |
| `fedora-vm@2.3` | exactly `2.3` |
| `fedora-vm` | invalid: a major version is never adopted by accident |

**In a workflows repository, a version is a release tag,** `fedora-vm/v2.3`: `@2` takes the newest usable `2.x` release and
`@2.3` exactly that one. See [workflows from their own repository](#workflows-from-their-own-repository).

**In this repository's `workflows/`, each workflow has one version,** the one its `workflow.yaml` declares. `@2` matches it
when its major is 2, and `@2.3` only when it is exactly `2.3`. Otherwise the guest or service is invalid, and says what is
there: `fedora-vm@3 not found; available 2.3.` A reference to a workflow whose `workflow.yaml` cannot be read says so, and so
does one to a workflow that manages something else.

What a reference resolved to is part of the loaded definition and of every hash below. Pages show it beside what was
written: a guest on `fedora-vm@2` shows `fedora-vm@2.3`. Runs and approval documents name the workflow at its version and
the commit its files came from. Resolution sits behind one interface, `IWorkflowSource`, in `Octopushy.Definitions`:
`LocalWorkflowSource` for a folder, `GitTagWorkflowSource` for a workflows repository, and nothing that reads definitions
knows which.

## Workflows from their own repository

```yaml
# octopushy.yaml of the lab repository
schemaVersion: 1
workflows:
  repository: git@github.com:jcarcaboso/octopushy-lab.git   # https://, ssh://, user@host:path, file:// or an absolute path
  # credential: { store: git/octopushy-lab }                 # optional
```

The workflows repository holds `workflows/<id>/` and `modules/`, laid out as above. The lab repository then holds data only:
**a lab repository that names a workflows repository and also has `workflows/` or `modules/` is an invalid revision**,
"Workflows come from &lt;repository&gt;; remove workflows/ and modules/ here." What a run executes is never a mix of two
repositories.

**Credential.** `credential` names a store key: an HTTPS token for an `https://` repository, or an SSH private key for an SSH
one. Without it, the lab repository's own credential (`system/git/credential`, set under **Repository**) is used when both
repositories are reached the same way, HTTPS or SSH; otherwise none. A path or `file://` needs none.

### Releases are tags, and a tag never moves

Octopushy keeps a second bare mirror next to the lab repository's, one per workflows repository, and fetches every branch's
objects and **every tag** on the same poll as the lab repository's branch, and on **Repository → Sync now**. A failed fetch is
shown on the Repository page; the releases already recorded keep resolving, from the mirror.

- **A release is a tag `<id>/v<M>.<m>`,** such as `fedora-vm/v2.3`: `M` and `m` are non-negative integers with no leading
  zeros (`0` itself is fine). Any other tag is ignored.
- **Its commit is the one the tag pointed to the first time Octopushy saw it,** recorded with when (`workflow_releases`). That
  commit is the release for good, and Octopushy keeps it in the mirror under a ref of its own.
- **At that commit, `workflows/<id>/workflow.yaml` must exist and declare the tag's `version`.** Otherwise the release is
  invalid: it is never resolved to, and the Repository page says why.
- **A tag that later points to another commit is not followed.** The first commit stays the only one used, and the Repository
  page says "fedora-vm/v2.3 was moved from &lt;a&gt; to &lt;b&gt;; the original commit is used. Moved tags are not followed."
  Release a new version instead.
- **A deleted tag stays a release** while its commit is in the mirror, which Octopushy's own ref sees to. If the commit is
  gone, as after the mirror was lost, a reference that resolves to it is invalid and says so.

### Resolution and revisions

For each reference in a lab repository's commit, `@M` takes the highest minor among the usable releases of major `M`, and
`@M.m` takes exactly that release; an invalid release named exactly says why it cannot be used. Each reference resolves to
`(workflow, version, commit)`, and the workflow is read from that commit's files: its folder and `modules/` there, checked
with the [path rules](#paths) as a local workflow is.

**A revision is the lab repository's commit together with what its references resolved to.** Its identity is the source, the
commit and the digest of those resolutions. So:

- **A new tag that changes a resolution is a new revision,** even with no new commit in the lab repository, and it is applied
  like a new commit: hashes are compared and runs proposed under each resource's policy. That is how a new minor release
  reaches every guest and service on `@M`. One pinned to `@M.m` resolves as before, so nothing is proposed for it.
- **A new major is offered, not applied.** The Repository page shows "fedora-vm 3.0 available, breaking" beside each guest
  and service on an older major. Upgrading is a change to the reference.
- **A revision is always read again with the resolutions it recorded,** never with newer releases: a run waiting for approval
  is built from exactly what it was proposed from.
- Head selection, the revision cache, bundles, pruning, runs, approval documents and the editor all use this identity. The
  editor validates a draft and its base with the releases recorded now, as a sync would read them, including a draft that
  changes a version.

**Hashes** are computed from the resolved commit's files. They cover the workflow's id, version and files, not its commit, so
the same files at the same version from another commit change nothing.

### What a run gets

Each attempt's bundle is the lab repository's files at the run's commit, with the workflows repository's `workflows/` and
`modules/` at the resolved workflow's commit, merged at the bundle root. Paths stay what they are, so a stage's `root` and a
guest's directory read the same, and agents need no change. Bundles are cached per pair of commits. Every run records the
workflow, its version and its commit, and the run page shows them.

### Paths

A workflow can only run what its hashes cover, so every path it names is checked:

- **`inputs`** is a file inside the workflow's own folder.
- **A stage's `root`** is inside the workflow's folder or under `modules/`. A path that leaves both with `..`, an absolute
  path, or one that goes through a symbolic link is refused. A root inside another workflow's folder is refused too.
- **Every path must exist.** A `playbook` or `prepare`, of a stage or an action, must be a file inside its stage's root.
- **An OpenTofu root** holds top-level `.tf` or `.tf.json` files and declares no `backend`: Octopushy keeps the state.

An error in a workflow makes the workflow invalid, and with it every guest and service that resolves to it. Their pages show
the workflow's errors with their own.

`snapshot: applied` is only on actions. A stage's playbook runs whenever something changes, and a new machine has no
snapshot to reuse.

### Inputs, the form and secrets

- **A guest's inputs** are `hardware`, `network` and `inputs` from `guest.yaml`. The workflow's `inputs` schema validates
  the object `{ hardware, network, inputs }`. `hardware` and `network` reach the OpenTofu stage as `guest.hardware` and
  `guest.network`, as before, and `inputs` reaches every stage: as the OpenTofu variable `inputs`, and as extra vars to the
  Ansible stage. OpenTofu warns about a variable a root does not declare, and goes on.
- **A service's inputs** are `inputs` from `service.yaml`, validated as `{ inputs }`. Every stage gets them: an OpenTofu stage
  as its variables, an Ansible stage as extra vars. There are no per-stage inputs.
- **The schema is also the form.** Forms for guests and services are rendered from it, with the optional `ui` hints, so a
  new field in a workflow appears in the UI without an engine change: see [the form](#the-form-ui-hints) and
  [changes from the UI](changes-from-the-ui.md). The server stores and serves `ui`; only the form reads it, except that a
  deploy generates a secret only where `ui.secrets` asks for that generator ([generated values](#generated-values)).
- **Secrets** are extra vars filled from the variable store. A workflow lists the ones a guest or service must provide in
  `secrets`; the guest or service provides each in `secrets` (the value) or `secretFiles` (the path of a private file
  holding it). Only the steps that run a playbook receive them, never a preview or an OpenTofu stage. A Proxmox token is
  never one, and a name may be set only once across `inputs`, `secrets` and `secretFiles`.
- **Extra vars** whose names start with `ansible_` or `octopushy` are refused: they are how Octopushy pins a connection.
  `{{ octopushy.guest_directory }}` is the guest's folder, or for a service stage the service's.

### The form: `ui` hints

A guest's form is its workflow's inputs schema, rendered as fields over `{ hardware, network, inputs }`; a service's is
`{ inputs }`. The form renders:

- objects with `properties`, nested to any depth, and arrays whose `items` is one schema, of values or of objects, with
  add and remove;
- `string`, `integer`, `number` and `boolean`, `enum` as a choice (an array of `enum` items as checkboxes), and `const`;
- local `$ref`s into `$defs` or `definitions`, with the keywords next to a `$ref` applying too;
- `title` and `description` as label and help, `required` as a mark, `default` for a new item, `minimum` and `maximum`,
  and `pattern` and `format` as hints. The server stays authoritative: it validates every change.

Keywords that only constrain values, such as `if`/`then`/`else`, `allOf`, `not`, `dependentSchemas`, `dependentRequired`,
`contains` and `uniqueItems`, are left to the server, and what it finds is shown next to the field. **Anything the form does
not render**, such as `oneOf`, `anyOf`, a list of types, `patternProperties`, or an object with no `properties`, is edited as
YAML for that part of the value, and keys of an object that its schema does not name are kept in a YAML box of their own.
Nothing is silently dropped.

`ui` in `workflow.yaml` is optional and small. Every hint is optional, and unknown ones are ignored:

```yaml
ui:
  order: [hardware, network, inputs]          # the form's sections, top to bottom
  fields:                                     # hints per field, by dotted path; [] is an array's items
    hardware.memory: { label: Memory, help: In MiB. }
    hardware.disks[].size: { label: Size, help: In GiB. }
    inputs: { order: [worker_server_url, worker_agent_version] }
    inputs.worker_server_url: { group: Server }
    inputs.worker_agent_digest: { group: Server }
    inputs.machine_t3_settings: { widget: yaml }
```

| Hint | For | What it does |
|---|---|---|
| `label` | any field | Shown instead of the property's name or the schema's `title` |
| `help` | any field | Shown under it instead of the schema's `description` |
| `order` | an object | Its properties in this order; those not listed follow in the schema's order |
| `group` | any field | Fields of one object with the same group are shown together, under the group's name |
| `widget` | any field | `text`, `textarea`, `select`, `radio`, `checkboxes`, `yaml` (edit it as YAML) or `hidden` (not shown, value kept) |

### Generated values

The [workflow wizard](changes-from-the-ui.md#the-workflow-wizard) deploys a new guest or service from a workflow. A workflow
asks it for generated values with more `ui` hints. Each one is generic: nothing in the engine names a workflow. The wizard
does not offer `manages: container` workflows yet; their hints are read only once it does. Without the wizard, each value is
written by hand: a VMID that is free, and a store key set under **Variables**, such as an enrollment token created under
**Agents**.

```yaml
ui:
  vmid: { generate: next-vmid }                  # propose the next free VMID; from: 200 starts looking there
  template: fedora-44                            # the template a new guest starts from
  access: { user: ops }                          # the login the setup stage uses on a new guest
  secrets:
    worker_enrollment_token:
      generate: agent-enrollment-token           # a one-time enrollment token, made at deploy
      labels: inputs.worker_agent_labels         # the token's labels, read from this field of the form
      name: inputs.worker_agent_name             # the agent's name, read from this field; the guest's name otherwise
      help: Made at deploy and stored for this guest.
    admin_password: { generate: random-password, length: 32 }
```

| Hint | What the wizard does |
|---|---|
| `vmid: { generate: next-vmid, from }` | Proposes the smallest VMID at or above `from` (100 by default; installations have no setting for it) that is free on the installation: not observed anywhere on it, since a cluster shares its VMIDs, not written in any `guest.yaml` under it at the head commit, valid or not, not bound to or reserved by a guest, and not held by a deploy that is not final yet. The person can change it. |
| `template` | Starts the template choice there. |
| `access: { user }` | Starts the setup stage's login there. The host key is a store key the person sets after the first boot, unless the workflow's machine stage has `hostKey: managed`: then the field starts empty, and Octopushy's own key is used where the installation lists the host under `snippets.hosts`. |
| `secrets.<name>.generate` | Offers to generate the secret instead of naming a store key: `agent-enrollment-token` or `random-password`. |
| `secrets.<name>.labels`, `.name` | For `agent-enrollment-token`: dotted paths into the form whose values start the token's labels and name. Without `labels`, the lab's agent labels. A guest whose inputs set `worker_agent_version`, named by `worker_agent_name` or its own name, is the agent's guest when updating it from **Agents**: see [Updating an agent from Agents](worker-routing.md#updating-an-agent-from-agents). |
| `secrets.<name>.length` | For `random-password`: 16 to 128 characters, 32 by default. |
| `secrets.<name>.label`, `.help` | Shown on the secret's choice. |
| `secrets.<name>.requiredWhen: { pointer, value }` | The secret is required when the value at the JSON pointer into `{ hardware, network, inputs }` is `value`, or is an array that holds it, such as `{ pointer: /inputs/machine_features, value: tailscale }`. Otherwise it is optional. The server enforces it. |

**The VMID is checked again when the deploy is committed,** against the branch the push lands on. If it was taken since the
review, nothing is committed and the refusal offers the next free one to review again with: the number is never changed
after the review.

**Free VMIDs are known only from a reliable observation.** Offering a VMID, and committing one, generated or typed, needs the
installation's latest successful observation to be:

- **recent:** no older than `Octopushy__Deploy__ObservationMaxAgeMinutes`, by default three observation intervals
  (`Octopushy__Scheduling__ObserveMinutes`, 5), so 15 minutes;
- **newer than any failed observation, and not dated ahead of the server's clock** by more than two minutes;
- **through the connection the installation has:** each observation records the endpoint, TLS verification and CA it went
  through. One taken through another endpoint than the installation declares at the commit being checked is no evidence;
- **able to see every VM:** Proxmox lists only the guests a token may audit, so the agent proves the list is complete, or
  says why not. It needs all of these:
  - `VM.Audit` on `/vms` that propagates to the VMs below. A grant on `/vms` alone reaches none of them;
  - `Sys.Audit` on `/access`, so the ACL list it reads leaves nothing out;
  - no ACL below `/vms`, or on a pool, which could narrow what the token sees.

  A token with full privileges and no ACL on single VMs or pools qualifies. One without those privileges is never trusted
  for free VMIDs: give the observing token those privileges.

  > **Known limitation: any ACL on a single VM or on a pool stops VMID allocation on that installation,** even with a full
  > Administrator token. The check cannot tell an ACL that narrows what the token sees from one that does not, so it fails
  > closed. The reason the wizard shows names the ACL paths, such as *"ACLs on /vms/150, /pool/lab may narrow what the token
  > sees below /vms"*. Do not remove ACLs you rely on to work around it. Until an authoritative check of one VMID's
  > availability replaces this proof (a listed follow-up), such an installation cannot be deployed to from the wizard;
  > deploy there in Git, with a VMID you know is free;
- **complete:** it lists hosts; every host `installation.yaml` declares at the commit being checked is listed; and it says
  whether it is a cluster, and a cluster says it is quorate. A standalone host has an explicit online state and is online.
  A node of a quorate cluster may be off: the cluster keeps every guest's configuration, an offline node's too, and lists
  its VMIDs.

Otherwise nothing is offered or committed. The reason names the installation and when it was last observed, such as *"home/
pve01 has not been observed successfully since 2026-11-04 08:00 UTC, more than 15 minutes ago. Refresh its observation
first."*, and the wizard offers **Observe now**. A `guest.yaml` under the installation that is not YAML at all refuses too:
the VMID it holds is unknown. A guest that is YAML but fails validation still holds the VMID it names.

**A generated secret** is made when the deploy is committed, never at the review:

- `agent-enrollment-token` creates a token as **Agents** does, with the labels and name shown in the review. It lives for
  `Octopushy__AgentChannel__GeneratedEnrollmentTokenMinutes`, three days by default and a week at most, so the guest can wait
  for an approval, be provisioned and be set up. A token that expired before setup enrolled is made again under **Agents**,
  and its new value set in the same key.
- `random-password` is 32 random URL-safe characters, or `length`.

Each goes into the variable store as a secret, under `proxmox/<installation>/<guest>/<name>`, or
`proxmox/<installation>/<guest>/<service>/<name>` for a service, with the secret's name verbatim ([store
keys](#store-keys)). The new definition references it, `{ store: … }`. The value is not shown by the deploy, logged, or
written to Git; it is returned only when an operator reveals it under **Variables**. A key that is already in the store refuses the deploy rather than replacing it. The key
leaves the lab out, so a guest in another lab with the same installation and guest names would get the same key: its
deploy is refused, and the first guest's value is untouched. Give the second guest's secret a key of its own. Choose the existing
key only for a value both may reuse, such as a password: an agent enrollment token enrolls one agent, so the second guest
needs a new token from **Agents**, stored at a key of its own. Earlier versions generated keys under `guests/<lab>/…` and
`services/<lab>/…`; definitions name those keys explicitly, so they keep working, and cleanup goes by the key each value
recorded. Each value records what it wrote: the store version, tagged
with the value's id, and its token. Once its change is final, and nothing at the branch head, no open change and no unfinished
run references the key, cleanup removes exactly that version, while it is still the one present, and revokes the token unless
it was used. A person may delete the key under **Variables** first, once nothing holds it
([deleting a key](credential-lifecycle.md)); cleanup then finds it gone and leaves anything set under that key since alone,
since a key set again continues after the version it had. A removal that fails is retried at every sync
([how generated values are removed](changes-from-the-ui.md#the-workflow-wizard)).

The server generates a value only where the workflow's `ui.secrets` asks for that generator for that secret; any other secret
names an existing store key. The managed SSH key a guest's setup logs in with is not a generated value here: Octopushy makes
it for every guest that needs one ([guest configuration](guest-configuration.md)).

### How a workflow runs

The run model has not changed. A workflow is read into the runs Octopushy already knows:

| Workflow | Run | What it does |
|---|---|---|
| `manages: vm` or `container`, the machine stage | provision, or retire for a retired or deleted guest | plan, approval, apply of exactly that plan, verify |
| `manages: vm` or `container`, the setup stage | configure: the `setup` action, or a declared action | preview, approval, playbook, plus the outcome approvals declared |
| `manages: service`, all stages | pipeline | a plan or preview of every stage, one approval, then every stage applied in order |

A guest has a provision run, then a setup run: a setup preview cannot describe a machine that does not exist yet, so the two
are not under one approval. [Configuring a guest](guest-configuration.md) has what a configure run does.

### Hashes

Each run has an inputs hash, and Octopushy proposes one automatic run per hash. Every hash covers the workflow the reference
resolved to: **its id and version, every file in its folder, and every file of the roots that run uses.** What was written
is not hashed, only what it resolved to, so `@2` and `@2.3` resolving to the same version are the same.

- **Provision:** the guest's definition without its description, links, policy, execution, secrets, secret files, schedules,
  `renamedFrom` and the access fields only Ansible uses; its host and installation settings; its template; the workflow; and
  the machine stage's root. Inputs are part of it, since OpenTofu gets them.
- **Configure:** the guest's inputs, secrets, secret files and access; the workflow; the setup stage's root; and the guest's
  own files outside `guest.yaml` and `services/`. Hardware and network are not part of it, and neither is a schedule, which
  says when an action runs, not what it does.
- **Service:** `service.yaml` without its description, group, links, policy and execution; the service's own files; how its guest is
  reached; the workflow; the roots of all its stages; and, when a stage fills an interface slot, the binding its
  installation names, without its description. A service with no such stage has the hash it had before interfaces.

Because a root must be inside the workflow's folder or under `modules/`, a change to a module a workflow uses changes its
runs' hashes, and a change to a module it does not use changes nothing.

## Definitions

### Variable-store references

Anywhere a store reference is accepted, use `{ store: <key> }` or `{ store: <key>, version: <positive integer> }`:

```yaml
token: { store: proxmox/korriban/api-token, version: 2 }
tls:
  caCertificate: { store: proxmox/korriban/ca, version: 1 }
```

The same syntax applies to SSH keys and to the secrets of guests and services. A reference contains only `store` and the
optional `version`; neither a quoted version nor zero, a negative number, or a fraction is valid.

For a new run, an unversioned reference pins the active store version before its first attempt; later attempts keep those
pinned versions. An explicit version expresses the desired binding, not proof that the credential has been verified, and
does not promote a candidate. Explicit candidate versions are blocked until promoted. The `system/` scope is reserved and
cannot be referenced by definitions.

**Renaming a key.** A key is the entry's identity: nothing renames or moves one, and moving a key to another folder is the
same as renaming it. The reference is in Git, the stored value is encrypted under the key's name, and run history records
it, so the change is a replacement made in this order:

1. Set the new key. Enter the value from its source, or reveal the old key's under **Variables** and copy it.
2. Commit the changed references. A new key starts at version 1, and a key deleted before continues after its last
   version, so change any `version` too.
3. Review the plans this causes. A reference in a guest, or in an installation's `connection`, is part of what a guest's
   plan is built from, so renaming a Proxmox token plans every guest of that installation again, and a run waiting on the
   old definition is no longer current.
4. Wait until **Used by** no longer lists the old key, which includes runs in progress.
5. Delete the old key. Its values go; which runs and attempts received which version stays on record. Deleting is refused,
   naming what holds it, while a definition file at the branch head names the key, valid or not, while scheduled
   observations of an invalid head's last valid revision use it, or while an open change, a run that has not finished or an
   attempt that may still receive it uses it ([deleting a key](credential-lifecycle.md)).

A reference to a key that is not set is listed under **Referenced but not set** and blocks its run until the key is set, so
a step taken out of order stops the work rather than delivering nothing.

### Store keys

A key is any name, but keys are easier to follow under **Variables** when they follow the lab repository's own hierarchy,
`labs/<lab>/proxmox/<installation>/guests/<guest>/services/<service>`, without the lab:

| Key | Holds | Example |
|---|---|---|
| `proxmox/<installation>/<key>` | An installation's own values | `proxmox/pve01/api-token`, `proxmox/pve01/ssh-host-key` |
| `proxmox/<installation>/<guest>/<secret>` | A guest's secrets | `proxmox/pve01/bb/machine_tailscale_auth_key` |
| `proxmox/<installation>/<guest>/<service>/<secret>` | A service's secrets | `proxmox/korriban/krb-app-01/web/web_password` |
| `shared/<name>` | A value several guests reuse ([shared store values](guest-configuration.md#shared-store-values)) | `shared/git-ssh-key` |
| `system/…` | Octopushy's own keys, which definitions cannot reference. They keep their own layout, lab included | `system/installation-snippets/home/pve01` |

The last segment of a secret's key is its name in the definition's `secrets:` or `secretFiles:` map, verbatim, underscores
included. The deploy wizard generates values at these keys ([generated values](#generated-values)), and suggests
`proxmox/<installation>/<guest>/host-key` for a guest's host key. Only `system/` is enforced; the rest is a convention, and
a key in another layout works the same.

### Repository settings: `octopushy.yaml`

```yaml
schemaVersion: 1
# workflows: { source: local }    # the default: this repository's workflows/
# workflows: { repository: <git url or path>, credential: { store: <key> } }
defaults:
  policy:
    approval: automatic           # automatic | manual
    # destructive: unset, so it follows approval
```

Holds where workflows come from and repository-wide defaults. `workflows.source: local`, which is also what an absent
`workflows` means, is this repository's `workflows/`; `workflows.repository` names a
[workflows repository](#workflows-from-their-own-repository). One or the other, not both. OpenTofu state needs nothing here:
Octopushy keeps every guest's state. Server settings (provider routing, agents, sign-in) stay out of Git.

### Lab

```yaml
# labs/home/lab.yaml
schemaVersion: 1
name: Home
timezone: Europe/Madrid           # for guest schedules and maintenance windows
execution:
  agentLabels: [home]             # optional: agents that may act on this lab's resources
```

A lab groups installations. It carries no state or lock of its own. Agents get their labels on the server when they enroll,
so an agent cannot grant them to itself. Labels are not needed to send work to the site that can reach it: the controller
routes by [reachability](worker-routing.md), and labels only narrow it further. `integrations` and `dns` are accepted and
do nothing: an installation's [interfaces](#interfaces) do what they were meant for.

### Proxmox installation and its hosts

```yaml
# labs/home/proxmox/moraband/installation.yaml
schemaVersion: 1
type: standalone                  # standalone | cluster
# manage: false                   # observed only: no guests, no runs (default true)
connection:
  endpoint: https://10.1.0.50:8006/
  tls: { verify: false }          # or caCertificate: { store: <key> }
  token: { store: proxmox/moraband/api-token }
hosts:
  moraband:
    datastores: { images: local, disks: local-lvm }
    bridges: [vmbr0]
    limits: { concurrentOperations: 2 }
```

An installation is the management domain: one standalone host, or a cluster whose hosts share a connection and a VMID space.
Hosts are listed in it rather than given folders, because guests are not nested under hosts (rule 2). Each host keeps its
own datastores, bridges, and capacity limits, and is its own failure domain. A cluster lists several hosts and may give each
its own endpoint. Defining an installation does not mean Octopushy manages the cluster, its membership, or its storage.

`snippets` sets a host up for the cloud-init snippets that carry a guest's host key, once
[`deploy/proxmox/snippets.sh`](../deploy/proxmox/snippets.sh) has run on it:

```yaml
snippets:
  datastore: local                # a directory datastore with snippets content; the default
  user: octopushy-snippets        # the SFTP-only account snippets.sh creates; the default
  hosts:
    moraband:
      hostKey: { store: proxmox/moraband/ssh-host-key }   # the host's own SSH host key, plain
      # address: 10.1.0.50        # default: the host of its API endpoint; port: 22
```

Each upload connects only to that host key. A guest whose workflow's machine stage has `hostKey: managed`, on a host
listed here, gets a host key of Octopushy's. See [host key trust](guest-configuration.md#host-key-trust).

`manage: false` makes an installation observed only: Octopushy reads its hosts and VMs and changes nothing there. No guest or
service may be defined under it, no run is made for it, and its token goes only to observations. See the
[safety boundary](safety-boundary.md).

One `token` reference is sufficient. Alternatively, omit it and configure both `readOnlyToken` and `privilegedToken` with
distinct store keys; mixed modes are invalid. Shared mode deliberately gives planning the same token as apply, so approval
does not make planning read-only. See [credentials](proxmox-credentials.md).

### Guest

```yaml
# labs/home/proxmox/korriban/guests/krb-app-01/guest.yaml
schemaVersion: 1
type: vm                          # vm | container: the same as its workflow's manages
lifecycle: active                 # active | retired
host: korriban
vmid: 310
template: fedora-44
workflow: machine-tools@1         # required, with a version: @M or @M.m
hardware:
  cores: 2
  memory: 4096
  disks:
    - { size: 32 }                # system disk; datastore from the host
network:
  bridge: vmbr0
  mode: static
  address: 10.1.0.31/24
  gateway: 10.1.0.1
inputs:                           # given to every stage, validated by the workflow's schema
  machine_tools_channel: stable
secrets:                          # extra var -> store key; only the playbook gets these
  machine_tools_token: { store: proxmox/korriban/krb-app-01/machine_tools_token }
schedules:                        # actions of the workflow, in cron, in the lab's timezone
  - { action: update-tools, cron: "0 6 * * *" }
links:                            # shown beside Open in Proxmox, never run; check: true opts into HTTP uptime
  - { label: Open admin console, url: "https://10.1.0.31:8443/" }
access:
  user: ops
  hostKey: { store: proxmox/korriban/krb-app-01/host-key }  # read through Proxmox, never scanned; not needed when
                                                            # the workflow delivers Octopushy's own (hostKey: managed)
  # address defaults to the static or reserved address. Octopushy logs in with its own key for
  # this guest; only a machine it did not create names one: sshKey: { store: shared/deploy-ssh-key }
policy:
  approval: automatic             # changes, including recreating the VM, run on their own
  destructive: manual             # deleting this VM or its disks waits for approval
  actions:                        # one action's approval, whatever starts it; see below
    update-system: { approval: manual }
```

Octopushy itself reads the placement and identity. `hardware`, `network` and `inputs` are validated against the workflow's
schema, so Octopushy does not need a VM model of its own. The machine stage also receives the host's settings, the
installation's connection and the template, so one shared OpenTofu module provisions every guest. Each guest has its own
state, so guests are planned, locked, and applied independently.

**One action can have its own approval.** An action's approval comes from the first of these that sets one: the guest's
`policy.actions.<action>.approval`, then the workflow's `approval` on that action, then the guest's approval as usual. It
applies whatever starts the action: a commit, a schedule or a person. The usual case is a frequent schedule, such as a
check every hour, that should not wait for a person each time on a guest under manual approval, or a system update that
should wait on an automatic one. It changes approval only: `destructive`, when unset, still follows the guest's approval,
so a destructive action on a manual guest keeps waiting. A guest's `policy.actions` names its workflow's actions,
`setup` included, and an action the workflow lacks is a validation error. Like the rest of `policy`, changing it starts no
run. The guest's page lists each action that takes its own approval, and where it was set.

**A guest's `links` are pages people open for it,** such as an appliance's admin console that no service manages. Its
page and its panel show each one as a button labeled with its `label`, beside Open in Proxmox, which opens
it in a new tab. Each `url` is an absolute `http` or `https` URL with a host and no user name or password; at most 16.
Changing links starts no provision, configure or service run. They are display-only by default; a link with `check: true`
also gets the same HTTP uptime probe and history as a service link, without SSH access. See [uptime](uptime.md).
A guest's link has no `tcp://` form, and is not listed on the Services page: a service's
[links](#service) do that.

`secrets`, `secretFiles`, `schedules` and `policy.actions` need a workflow with a setup stage, and so does `access.user` for it to log in.
So does `access.hostKey`, unless the guest's host key is Octopushy's: a container's is pinned from its create task
([the host key of a container](guest-configuration.md#the-host-key-of-a-container)), and a VM's is Octopushy's when the
workflow's machine stage has `hostKey: managed` and the installation lists the guest's host under `snippets.hosts`
([host key trust](guest-configuration.md#host-key-trust)). In that order: a declared `access.hostKey` always wins, a
container never takes a managed key, and `hostKey: managed` is refused on a container workflow. `schedules` name the
workflow's actions, `setup` included. `profiles` is passed to the machine stage and
not applied otherwise yet.

### Service

```yaml
# labs/home/proxmox/korriban/guests/krb-app-01/services/web/service.yaml
schemaVersion: 1
workflow: web@1                   # a workflow with manages: service
group: { id: example-apps, name: Example apps }
links: ["https://web.home.example.org/"]   # where people open it: shown and checked, never run
inputs: { port: 8000 }            # given to every stage
secrets:
  web_password: { store: proxmox/korriban/krb-app-01/web/web_password }
policy: { approval: manual }
```

Each service folder is one deployment instance, such as `home/korriban/krb-app-01/web`, with its own status, approval, and
failure domain. The workflow defines ports, DNS, routes and verification. A service's panel shows `links`, which an agent checks
for [uptime](uptime.md). On Home's launcher, services with the same `group.id` share a section, even across guests and
domains. Set `group: { id: home-assistant }` in each related `service.yaml` and add `name: Home Assistant` inside `group`
in just one of them. If several services set `group.name`, the last one by alphabetical service address wins. If none set
a name, the heading uses the ID. Services without a group still appear under their link domains or under "No domain".
Changing `group` or `links` does not trigger a run. The host names a stage sets, such as its DNS records, are opened and
checked the same way when the workflow declares them: see
[names a stage sets](#names-a-stage-sets). `secrets` and `secretFiles` reach only the workflow's Ansible stages, so a workflow with
none refuses them.

### Maintenance windows

```yaml
# in lab.yaml, or the policy of any resource below it
policy:
  windows:
    - { days: [sat, sun], start: "02:00", hours: 6 }
    - { days: [wed], start: "22:00", hours: 2 }
```

- **Windows are optional.** Without one, an automatic change runs as soon as it is ready. A resource can have several
  windows; they flow down like the other settings, and the nearest list wins. Times use the lab's `timezone`.
- **A window only limits when an automatic change may start.** An attempt that has started finishes even after the window
  closes. A change waiting for a window shows when it will run.
- **Approving a manual change runs it at once,** unless the approver chooses to wait for the next window.

### Template

```yaml
# templates/fedora-44/template.yaml
schemaVersion: 1
os: fedora
source:
  url: https://dl.fedoraproject.org/pub/fedora/linux/releases/44/Cloud/x86_64/images/Fedora-Cloud-Base-Generic-44-1.7.x86_64.qcow2
  checksum: sha256:28680fe5b371a5a82ebf43a31926e086a168e59949d03969c5093e7071f90b7f
availableOn: [home/korriban, home/moraband]
```

A template is a base image, and is data: the image URL and its checksum. For a container it is an OS template, such as
Proxmox's `debian-13-standard_13.6-1_amd64.tar.zst` with the SHA-512 its signed `aplinfo` index gives; a `fileName` may end in
`.tar.gz`, `.tar.xz`, `.tar.zst` or `.tar.bz2`.

A VM template can instead be **built** by Octopushy from a Nix flake output, and kept on the server:

```yaml
# templates/nixos-base/template.yaml
schemaVersion: 1
os: nixos
source:
  build:
    workflow: nixos-host@1   # resolved as a guest's is; the flake is that release's modules/nixos
    output: base-image       # packages.x86_64-linux.base-image
    lock: flake.lock         # optional: the lab's lock, next to template.yaml
availableOn: [home/moraband]
```

Each sync queues one build per build key (the resolved workflow commit, `output`, the system and the lock's SHA-256) that a
guest whose lifecycle is active needs, on any connected agent that advertises `nix`. A guest using the template gets its
provision run once the image is built, and waits until then with "Waiting for the image of template `<id>`."; a new release
or a new lock is a new key, and plans its guests again. A failed build is not retried by itself:
`POST /api/templates/{id}/build` queues it again. The workflow must resolve, its release must have `modules/nixos/flake.nix`,
and a named lock must exist, or the template and its guests are invalid. See [built templates](built-templates.md).

## Services and their runs

### One approval, first

Plan and preview every stage, approve once, then apply them in order. **Nothing changes before that approval.** A service's
run is one run, and its steps read as one timeline:

```
expose  plan
deploy  preview
        approval          one document, covering every stage
expose  apply
deploy  playbook
```

The approval is bound to **one document covering every stage**, as `preview.json` is for a configure run. Octopushy writes it
when the last preview ends. It lists each stage with the workflow at its version and the SHA-256 of the saved plan or
preview that stage will apply, and what the plan said. An approval names that document's SHA-256, and each apply is refused
unless the document still has that digest and names exactly the artifact it is about to send. The document is on
`GET /api/runs/{id}`, under the step's `approval.document`.

**The limit: an OpenTofu plan runs provider code before approval, with whatever credentials it holds.** "Nothing changes" is
a property of OpenTofu and of the provider, not something Octopushy can enforce on a plan. A provision plan holds the
read-only token for this reason. An OpenTofu stage of a service holds nothing, so its plan has no token to misuse. An
Ansible preview has no such limit: it gets the public host key only, and never contacts the guest. A `prepare` playbook
runs on the agent, as it does for a guest.

A plan with no changes has nothing to apply: its apply step is skipped, and if no stage has anything to change the run needs
no approval. An Ansible stage always counts as a change, since nothing can show what a playbook will do. A declared outcome
with `result: failed` fails the stage, and `result: succeeded` passes it.

### Policy

**The default is automatic deployment.** With no explicit `policy` on a service, it takes what is configured:
`octopushy.yaml` defaults, lab, installation, guest. A service adds only its own override, and the nearest setting wins.
If nothing is set anywhere, approval is `automatic`.

**Destructive plans keep the [destructive rules](#rules)** (rule 11): an OpenTofu plan with a pure delete, or a stage the
workflow declares `destructive: true`, waits under `destructive: manual`, whatever `approval` says. The VM guard applies to a
guest's provision run and not to a stage. A stage has no such guard, so a stage's plan counts deletes and replaces together,
and a stage that replaces something under `destructive: manual` waits.

### No rollback

A failed stage stops the pipeline. The stages before it stay applied, and nothing undoes them: a later stage's failure says
nothing about an earlier one, and a workflow may not be safely reversible.

**Retrying continues from that stage without a new approval, unless the inputs changed.** Retry is on the failed step, or
`POST /api/runs/{id}/retry-stage`. It is refused, and a new run is needed, when:

- **The inputs changed,** or a newer run exists, or the service went missing or invalid. The approval was of something else.
- **A failed OpenTofu apply moved its stage's state.** OpenTofu will not apply a saved plan to a state that changed, and a new
  plan would be a document nobody approved. So this one takes a new run, which plans what is left. If the apply failed
  without changing the state, the same plan is used again.
- **A change may have been lost.** An uncertain attempt is closed by a person, as for any run, and cannot be repeated. A plan
  or preview that failed changed nothing, so Deploy is the way on.

Deploy on the service's page, or `POST /api/services/{id}/deploy`, starts a new run whatever the last one did.

**Run again** on any failed run's page, or `POST /api/runs/{id}/run-again`, does the same for the work that run did, of any
operation: a guest's provision or retire plans the guest again, a configure run runs its action again, a rotation starts
again, and a pipeline deploys again. It is a new run at the latest revision. It plans again, takes its own approval, and is
refused for the same reasons starting it from the guest's or service's page would be. It is offered only on the latest run of
that work: once a newer one exists, that one is where to look. An uncertain run is closed first, and then it is a failed run
like any other.

### Later stages cannot use results of earlier ones

Every plan is made before anything applies, so a stage uses repository inputs only. There are no stage outputs. A value one
stage produces and another needs belongs in the repository, or on the machine for a later stage's playbook to read when it
runs. The one exception is between guests, not stages: a guest's setup can [report values to its peers](#reports-and-peers).

### Readiness and turns

**Provision, then setup, then services.** A service waits until its guest is bound, its provisioning has caught up with its
definition, and its setup, if its workflow has a setup stage, has been applied at its current inputs. It shows as *waiting*,
not failed, and says what for.

**This is checked again at dispatch.** A run can wait a long time for its turn or for a person, and the guest can change
meanwhile. So every step that changes something re-reads the guest, both when its attempt is created and when it is handed
to an agent. Until it holds the run stays where it is, its approval stays good, and the run says what it waits for. A change
held at dispatch goes back to its run and leaves the queue, so it cannot crowd out the guest's setup it is waiting for.

**One change at a time on a guest, with its services.** Nothing that changes a guest starts while something else is changing
it. That covers only what changes something: a plan or preview can run beside it, and **a run waiting for approval does not
hold its siblings**. An uncertain run does hold them, until a person closes it, because it may still be running. A guest's
own run does not wait for a service's work that is only queued, since that may itself be waiting for the guest.

**A failed service marks neither its guest nor its siblings.** A guest's setup failing does hold back its services, since
they would be deployed on a machine that is not prepared, and they say why.

**One automatic run per input hash** ([hashes](#hashes)). A failure is not repeated by itself: it waits for a new commit or
a person. A guest's setup changing does not run its services again, and a change to a service does not plan or configure its
guest. A provision run that creates or replaces something may have made a new machine, so its setup and then its services
are proposed again.

**A provision run that only updates in place proposes nothing more.** More cores or memory, or a bigger disk, is the same
machine, and hardware is not part of the configure hash, so setup does not run again for it. What the guest makes of the
change is its workflow's. A bigger disk is the case to know: Proxmox grows a running VM's disk, and the guest sees it at
once, but not the partition and filesystem on it, which cloud-init grows only at boot. A workflow whose guests should use
the space grows them from inside the guest. `octopushy-lab`'s `fedora-vm` does so from 1.17: its setup installs a udev rule
that grows `/` online whenever the kernel sees a disk's new size, and every setup run grows a disk raised before.

### Services on a guest

Services are read from `services/<id>/service.yaml` in the guest's folder. A guest's page lists them with their status and
last run, and each has a page with its workflow, stages, policy and history. `GET /api/services/{id}` has the same.

An invalid `service.yaml` marks only that service. An invalid `guest.yaml` marks the guest's services invalid, and they are
not treated as gone. A renamed guest keeps its services and their state.

**The key follows who manages the machine, not what kind of Ansible work runs.** Decided by the owner on November 3, 2026:

- **On a machine Octopushy provisions, any Ansible stage logs in with Octopushy's own key.** A service's Ansible stage counts
  exactly as a guest's setup stage does, so a guest whose only Ansible work is a service gets a key of its own, as described
  in [guest-configuration.md](guest-configuration.md#ssh-identity). The private half reaches only that guest's `playbook`
  steps, never a preview or an OpenTofu stage, and a run binds only its own guest's key.
- **An explicit `access.sshKey` still wins**, and a guest that names one gets no key of Octopushy's.
- **A machine Octopushy does not manage has to name `access.sshKey`.** Octopushy puts its key on a machine only through an
  apply of that guest's provisioning, and never forces it on otherwise. What it checks is a record, not ownership: **a
  successful provisioning apply carried the public key, or a login with it alone worked.** Where neither is recorded,
  nothing that would log in with Octopushy's key starts, for setup and services alike, and Deploy, Configure and a schedule
  are refused with a message saying to name `access.sshKey`.

**Only a valid service gives its guest Octopushy's key, and once issued the key stays.** Once Octopushy has issued a key for
a guest, the guest keeps wanting it until the guest is retired or names `access.sshKey`, whatever happens to its services or
its workflow: a service broken in any way, removed, or a workflow without a setup stage. Taking Octopushy's public key off a
machine is never worth provisioning it again for, and a key left on a machine is harmless: nothing logs in with it unless
Ansible work asks for it, and that work is held to the delivery record above.

**Adding a valid service with an Ansible stage to an existing guest delivers the key the way a setup stage does.** It
changes the guest's provisioning hash, so the guest is provisioned again first, and the service waits for that. For a VM that
is an in-place update and one reboot.

### Removal

Deleting a service's folder in Git, or using **Remove** on the service's page, reports the service as *missing* and
proposes a removal run built from the revision the service was last applied from (or last defined in). The removal runs
the workflow's removable stages in reverse order under one approval and the service's `policy.destructive`: OpenTofu
stages plan and apply with `destroy`, and Ansible stages that declare `remove:` preview and run that playbook (always
counted as destructive). Ansible stages without `remove:` are skipped. Once every removal stage finishes, the service is
retired, keeping its run history. **Plan removal** on the service page proposes it again after a cancellation or failure,
and restoring the folder cancels a removal that has not started changing anything.

When a workflow declares no removal steps (no OpenTofu stages and no Ansible `remove:` playbook), deleting its folder
starts no run: the service is shown as *missing* and what it deployed stays on the guest.

**Detach** stops managing a service and leaves what it deployed on the guest. **Detach** on the service page deletes its
folder in one commit and forgets the service with no removal run; a service whose folder was already deleted offers
**Detach instead** on its service page and panel, typed to confirm. Detaching cancels any non-mutating
active run, deletes the service's OpenTofu state, marks the service detached and retired, and keeps its run history.

Removing or detaching the guest still removes its services as resources and ends their active runs.

## The earlier format is refused

There is nothing to migrate (a fresh start, decided November 3, 2026), so the recipe format is not read alongside:

- **A `recipes/` folder** makes the whole repository invalid, with a message pointing here.
- **A service folder with `pipeline.yaml`** makes that service invalid, with a message pointing here.
- **`provision`, `setup` and `recipe` in `guest.yaml`** are unknown fields, refused by its schema, and a guest without
  `workflow` is invalid.

## Validating offline

`octopushy-validate` reads a repository the way the server does, with the same `Octopushy.Definitions`, and prints every
issue with its file and line, then what each guest and service resolved to:

```sh
octopushy-validate <config-dir> [--workflows <git url|path>]
octopushy-validate --workflows-only <dir>

just validate examples/lab
# or
dotnet run --project backend/src/Octopushy.Validate -- <config-dir>
# or, with no .NET installed
docker run --rm -v "$PWD:/repo:ro" docker.io/skorcius/octopushy:validate-main /repo
```

- **Without `--workflows`,** workflows are the repository's own `workflows/`, or the release tags of the workflows repository
  its `octopushy.yaml` names, fetched with Git's own credentials.
- **`--workflows <url>`,** a Git URL (`https://`, `ssh://`, `user@host:path`, `file://`) or a bare repository: its tags,
  resolved exactly as the server resolves them, with the same code. A validation has no history, so a tag is taken where it
  points now; an invalid release is a warning.
- **`--workflows <dir>`,** a directory with `workflows/`: every workflow at the version its `workflow.yaml` declares, as it is
  on disk, the way local workflows are read. This is for a workflows repository's own CI, with a fixture lab repository.
- **`--workflows-only <dir>`** checks every `workflows/*/workflow.yaml` in a directory and the paths it names, with no lab
  repository.

It exits 1 when there is an error, 2 for a usage error, and 0 otherwise; warnings are printed and do not fail it. The image
`validate-<version>` (and `validate-main`) is published with the others, and runs as `octopushy-validate`.

**CI in the workflows repository** checks its workflows alone, then against a fixture lab repository that names them at the
versions on the branch:

```yaml
# .github/workflows/validate.yml in octopushy-lab
on: [push, pull_request]
jobs:
  validate:
    runs-on: ubuntu-24.04
    container: docker.io/skorcius/octopushy:validate-main
    steps:
      - uses: actions/checkout@v6
      - run: octopushy-validate --workflows-only .
      - run: octopushy-validate tests/fixture-config --workflows .
```

**CI in the lab repository** resolves its references against the workflows repository's tags, as the server will:

```yaml
# .github/workflows/validate.yml in homelab-config
on: [push, pull_request]
jobs:
  validate:
    runs-on: ubuntu-24.04
    container: docker.io/skorcius/octopushy:validate-main
    steps:
      - uses: actions/checkout@v6
      # A private workflows repository needs a credential Git can use, such as a read-only deploy key or token.
      - run: octopushy-validate .
```

## The first journey through the files

New VM → configured guest → working service:

1. Add `guests/<id>/guest.yaml` under an installation, naming a workflow whose `manages` is its `type`, `vm` or `container`. Octopushy proposes provisioning:
   the plan of the workflow's machine stage for that guest.
2. Once the guest is provisioned and verified, Octopushy runs the workflow's setup stage, if it has one.
3. Add `services/<name>/service.yaml` under the guest, naming a workflow with `manages: service`. Once the guest's provision
   and setup are done, Octopushy plans and previews every stage, applies its policy to them once, then applies them in order.

Each step is a separate proposal. A failure in one guest or service blocks only what depends on it.

## Interfaces

A lab may span sites that each run their own shared systems, such as DNS servers. An **interface** is a named slot,
such as `dns`, that a site fills for the services there. Octopushy knows nothing of what a slot is: a binding is data
handed to the stages that ask for it. [ADR 0006](adr/0006-interfaces-bound-per-installation.md) records why.

A **binding** is a file in the lab, `labs/<lab>/interfaces/<slot>/<name>.yaml`:

```yaml
# labs/home/interfaces/dns/moraband.yaml
schemaVersion: 1
description: Moraband's house
inputs:                                  # what they mean is the workflows repository's
  primary: { name: mrb-dns-01, address: 10.1.0.178 }
  secondaries: [{ name: umb-dns-01, address: 10.1.0.179 }]
secrets:
  dns_api_token: { store: dns/moraband/api-token }
```

An **installation** names one binding per slot:

```yaml
# labs/home/proxmox/moraband/installation.yaml
interfaces:
  dns: moraband
```

A **stage** of a workflow with `manages: service` declares the slot it fills:

```yaml
stages:
  - { name: deploy, executor: ansible, root: ../../modules/ansible/compose, playbook: deploy.yml }
  - { name: dns, executor: ansible, root: ../../modules/ansible/dns-records, playbook: records.yml, interface: dns }
```

- On an installation that binds the slot, the stage gets the binding's `inputs` as one extra var named after the slot
  (`dns` above), and its `secrets` as extra vars of their own (`dns_api_token`). The service's own inputs and secrets
  come as for any stage. The binding's file, without its `description`, is part of the service's
  [hash](#hashes): changing it proposes a run of every service whose stages it fills.
- On an installation that binds no such slot, the stage is not part of the service's runs. Its other stages run.
- `interfaces/<slot>.schema.json` of the workflows repository, at the stage's release, says what a binding holds. It
  validates each binding a service gets, as `{ inputs }`; an error makes that service invalid and points at the binding.
- An installation naming a binding that does not exist is invalid. A service whose input or secret has the name of the
  slot or of a binding's secret is invalid, and a binding's secret cannot be a Proxmox token.
- Only an Ansible stage fills a slot: OpenTofu stages get no secrets yet. It connects to its guest like any stage, so
  a playbook that talks to the slot's systems delegates those tasks to the agent (`delegate_to: localhost`). Routing
  does not model that second endpoint: the agent chosen reaches the guest, and is expected to reach the slot's systems
  from there.
- When a service is deleted, an interface stage runs its `remove:` playbook if it declares one, in reverse stage order with the other stages.

## Names a stage sets

A stage of a workflow with `manages: service` may say which of its inputs are the host names it sets, such as the DNS
records a `dns` stage writes. Octopushy knows nothing of what sets them: `names` is a path into `{ inputs }`.
[ADR 0007](adr/0007-names-a-stage-sets.md) records why.

```yaml
stages:
  - name: dns
    executor: ansible
    root: ../../modules/ansible/technitium
    playbook: records.yml
    interface: dns
    names: inputs.dns_records[].name     # each item's name; [] goes through an array
```

- **Where the stage runs, each name is where the service is opened, and what uptime checks,** as `https://<name>/`, after
  the service's own `links`. A stage whose interface slot its installation does not bind sets no names.
- **A link that already opens a host stands for that name,** so a service that needs a path, a port or `http` writes a
  link with that host, and the name is shown beside it but not checked twice.
- **Only host names are kept.** A trailing dot is dropped and a name is lower-cased and kept once. A name that is not a
  host, such as `_dmarc.example.com` or `*.example.com`, or a value that is not a string, is left out.
- **Names follow the head revision, as links do, and change nothing a run does.** A name is checked from the commit
  that adds it, so it reads as down until the stage has set it. The inputs it is read from are part of the hash already.
- `names` is allowed on any stage of `manages: service`, and refused on any other workflow.

## Reports and peers

Some guests have to know a value another guest makes, such as the certificate fingerprint each member of a DNS cluster pins
for the others. A person used to read it from one guest's run log and commit it to every other guest's `guest.yaml`. Instead,
a workflow of `manages: vm` or `container` with a setup stage can declare what its setup reports, and whose reports a guest
gets. [ADR 0010](adr/0010-guests-report-to-their-peers.md) records why.

```yaml
reports:
  certificate_sha256: { pattern: "[0-9a-f]{64}", description: The node's own TLS certificate }
  cluster_role: { pattern: standalone|primary|secondary }
peers: inputs.technitium_members[].name     # each value names a guest of the same lab, by id
```

A playbook of the setup stage reports with `set_stats`:

```yaml
- ansible.builtin.set_stats:
    data: { octopushy_reports: { certificate_sha256: "{{ fingerprint }}" } }
    aggregate: true    # two tasks reporting different names both count
    per_host: false
```

- **What is kept.** Octopushy keeps a value only from a playbook step of the guest's own configure run, of any action, whose
  playbook ended as it meant to. That includes a declared outcome. The step reached the guest over its pinned host key, so the
  value is as trustworthy as that pin. A failed or uncertain run keeps nothing. The workflow has to declare the name, and the
  whole value has to match its pattern. A value is at most 256 characters, a guest's setup reports at most 8, and the agent
  drops any value that holds a secret. A new value of a name replaces the old one. The step's detail names anything that was
  not kept.
- **What a peer gets.** Every playbook of a guest whose workflow names `peers` gets `octopushy.peers`. It is keyed by peer id
  and holds the `address` the peer's setup connects to and the `reports` it made over a connection to that address. A
  report made at an address the peer no longer has is left out. So are names this guest's workflow does not declare.
- **Who is a peer.** A guest of the same lab, valid and not retired, whose id a value at the `peers` path names, and whose
  workflow has the same id as the guest's. A guest is never its own peer. A name that matches no such guest is left out, so
  a playbook has to treat a missing peer as unknown.
- **The approval covers it.** The value of `octopushy.peers` is fixed when the run is made and goes into the manifest of the
  preview a person approves. The playbook gets exactly what was approved.
- **A new report is a change.** When what a guest's peers report differs from what its last setup got, its setup is
  proposed once with the reason `peer`, the same way a [followed store value](#hashes) proposes it. The guest's policy
  applies as for any setup run. Values that do not move propose nothing more, so two guests that report to each other
  settle. The first time a guest's peers are recorded, no run starts.
- **A new machine reports again.** A provision run that creates or replaces a guest's machine forgets what that guest
  reported, so its peers get nothing from it until its setup runs again.

Octopushy still knows nothing of what a value means. It does not order work between guests. A playbook decides from what it
gets, for example to form a cluster only once every member's certificate is known. Reports are not inputs: they are not in
the guest's configure hash and are not shown as definitions.

## Later

### Clusters

A cluster is a set of guests with stages applied to them, under one approval. A stage runs on each member in turn, starting
with the first listed, because a run connects to one guest with its own key and may bind only that key. A failed member
stops the rest. When a member is replaced, the cluster's run is due again. A `clusters` folder in a lab is not read today,
and the lab shows a warning.

### Build order

1. **Stages with one approval, and services shown on guests.** Built.
2. **Workflows kept in the lab repository, with versions, and the offline validator.** Built.
3. **A workflows repository resolved by tags,** with immutable tags recorded per commit. Built.
4. **Interfaces, and secrets for OpenTofu stages.** Interfaces are built, bound per installation: see
   [Interfaces](#interfaces). Secrets for OpenTofu stages are not: a stage's plan gets its token then, which is the
   limit stated above, and `lab.dns` goes.
5. **Containers.** Built: `type: container` and `manages: container`.
6. **Clusters.**

### Left out for now

- `interfaces` on a lab (they are bound per installation), `dependsOn` between services, and any other unknown field:
  refused by the schemas.
- Secrets on an OpenTofu stage. A stage's state is always the built-in state.
- A list of what changed since the last success for a service's stage preview, which a configure run's preview has.
- Choosing an action for a service: its page offers Deploy only.
