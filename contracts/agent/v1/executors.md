# Executor inputs and outputs (agent protocol v1)

Each `Assignment` names an `executor` and an `action`. `input_json` and
`outputs_json` are JSON objects with camelCase fields, as below. Secrets never
appear in `input_json`; the input names them, and their values arrive in the
assignment's `secrets` map. The agent replaces every secret value with `***` in log
lines and error messages.

Unknown top-level input fields are ignored, so the server can add fields without breaking
older agents. An executor that cannot parse its input fails the attempt. Outputs are
`{}` when an action has none.

Messages are at most 64 MiB in each direction. `Welcome.max_concurrency` 0 means 1
and `heartbeat_seconds` 0 means 10. `Hello.running_attempt_ids` includes attempts the
agent accepted and is still holding for capacity. The controller assigns an attempt before it
writes its `Assignment`. One it never began to write, because the connection closed first,
goes back in its queue and may be sent to any agent; nothing is asked of the agent. One whose
write began is decided by its result or its lease: a change is then uncertain, because an agent
restored from a snapshot cannot know what it received. The agent sends `AttemptStarted`
again on each new connection while an attempt runs. `Hello.capabilities` lists features
that are not executors; a controller sends built-in OpenTofu state work only to agents
that advertise `opentofu-builtin-state`, and older agents send no capabilities.

### Which executors an agent offers

The agent probes its executors when it starts and again every 5 minutes: the tool runtime's
`--version` (or `tofu version` with the `local` runtime), `octopushy-ansible --version` with
the `local` runtime, and `nix --version` with the Nix store's free space. A probe never pulls
an image, starts a container or takes a lock, and each gives up after 20 seconds. `proxmox`
needs no tool and is always offered.

`Hello.executors` lists what is offered and `Hello.unavailable` says why each other executor
the binary knows is not, in at most 300 characters without control characters. When a probe
finds a change, the agent sends `ExecutorsChanged` with the whole new set; the controller
offers work by it from then on and leaves attempts already running alone. A controller
keeps only the executor names it knows from `unavailable`, cleans and bounds every reason
again, and shows reasons only as text. An older controller ignores both.

Every sixth heartbeat (once a minute at the default 10 seconds) carries a `StorageReport`:
free space of the state directory's, the work directory's and the Nix store's file systems,
each listed once, from `statvfs`; and the size of the provider cache and of Nix's cache from
a walk of at most 20,000 entries, measured every 5 minutes. `octopushy agent doctor` prints
the same probes and figures, with the Nix store's size, without connecting.

### Changes and reads: `Assignment.mutating`

`Assignment.mutating` says whether the attempt may change infrastructure. The controller
sets it from the attempt's own record, the same flag that decides on its side whether a
lost or cancelled attempt is uncertain. So an `ansible` `run` that only verifies a login
is a read, and a playbook that changes the guest is a change. The agent follows the flag
when it is set, either way, with one exception: `opentofu` `apply` and `proxmox`
`set-protection` are changes whatever the flag says. When it is absent, from an older controller, the agent decides
by executor and action: `opentofu` `apply`, `proxmox` `set-protection` and every
`ansible` `run` are changes. An older agent ignores the flag and uses that table.

### Restarts

The agent keeps a marker per attempt in its workspace, written durably (file and directory
entry synced) when the attempt is accepted and again when it starts. For `opentofu`
`apply`, `ansible` `run` and `proxmox` `set-protection`, it writes it once more right before
the first thing that changes anything: the `tofu apply` process, each `ansible-playbook`
process, and the protection `PUT`. If that write fails, the change is not started and the
attempt fails. A tool has the workspace mounted and could rewrite the marker, so for a change
the agent first records that it started beside the workspace, where no tool reaches. Once that
record exists a restart reports `uncertain`, whatever the marker says or whether it is still
there. What a restart reports for an attempt it lost:

| Marker | Outcome |
|---|---|
| Accepted, not started | `failed` |
| Started, a read | `failed` |
| Started, a change of an action above, before its change started (an image pull, `tofu init`, a Proxmox read) | `failed`, "nothing ran" |
| Started, a change, after its change started | `uncertain` |
| Started, a change of any other action, or a marker from an older agent | `uncertain` |
| Missing a field, torn or unreadable | `uncertain` |

An interrupted `apply` reports the state in its workspace, whatever the outcome.

### Cancellation and operator Force stop

Normal `CancelAttempt`, with `force` absent or false, cancels queued work and
read-only attempts. It never interrupts a running mutation, which is any attempt that
`Assignment.mutating` calls a change, from its start. Lease loss and agent
draining do not override that rule.

An agent advertising `forced-mutation-stop-v1` accepts `CancelAttempt.force=true`
for an explicit operator Force stop. The controller must not send force from
normal cancellation or to an agent without that capability. A forced queued
attempt is cancelled before starting. A forced running mutation is uncertain,
even if its tool exits zero after stopping. OpenTofu uses the SIGINT, SIGTERM,
hard-kill sequence described below and reports complete saved state. Ansible
terminates the playbook process, then escalates to a hard kill. Remote work may
continue; force does not roll back changes or permit an automatic retry. Older
agents refuse to interrupt mutations, so their tools keep running.

## Enrollment token and CA

An enrollment token is `opy1.<secret>.<fingerprint>`: `secret` is base64url without
padding and goes in `EnrollRequest.token`; `fingerprint` is the lowercase hex
SHA-256 of the agent CA certificate in DER form. The agent fetches the CA from
`GET <server>/agent/ca.pem` (PEM; the TLS certificate is not checked for this one
request), refuses it unless the fingerprint matches, and from then on connects
with that CA as its only trust root.

The agent's certificate subject CN is its agent ID. The certificate is valid for
30 days; the agent renews it when less than a third of its validity remains.

## `proxmox`

All actions take a `connection` and the secret `proxmox.token`, formatted
`USER@REALM!TOKENID=SECRET` and sent as `Authorization: PVEAPIToken=<token>`.

`proxmox.token` is a wire alias, not a choice the worker makes. The controller
selects the pinned read-only credential for `observe`, `verify-guest`, and
`verify-absent`; `set-protection` receives the pinned privileged credential only
after the run's approval gate. OpenTofu `preview` also receives read-only, while
`apply` receives privileged. In shared mode, these actions use the same pinned
token, with the approval gate unchanged for privileged work.
See [credential roles and rollout limits](../../../docs/proxmox-credentials.md).

A GET that fails on the way or with a server error is tried up to three times in all, with a
short, doubling wait, and the attempt log says each time why. A missing guest, a guest agent
that does not answer, and the guest agent's exec status are not tried again. No other request
is ever repeated, except the protection PUT of `set-protection` below.

```json
{ "endpoint": "https://10.1.0.10:8006/", "verifyTls": false, "caCertificatePem": null }
```

`caCertificatePem`, when set, is the only trust root for that connection, and it is
verified even if `verifyTls` is false; a missing `verifyTls` means true. VMs and
containers are located through `GET /api2/json/cluster/resources?type=vm`, which lists
both and works for standalone hosts and clusters alike. A VMID is one namespace across
the two. Proxmox hides VMs a token cannot audit, so before
concluding that a VM is absent the executor checks that the token has `VM.Audit` on
`/vms/<vmid>`, and fails if it does not.

### `observe`

Examples: [input](examples/proxmox/observe.input.json), [output](examples/proxmox/observe.output.json), [that cannot show every VM](examples/proxmox/observe.output.incomplete-visibility.json).

Input: `{ "connection": { … } }`

Output:

```json
{
  "version": "8.4.1",
  "cluster": { "name": "home", "quorate": true },
  "hosts": [
    {
      "name": "korriban", "online": true, "cpu": 0.07, "maxCpu": 16,
      "memoryBytes": 12884901888, "maxMemoryBytes": 68719476736, "uptimeSeconds": 86400
    }
  ],
  "guests": [
    {
      "vmid": 210, "name": "krb-crt-01", "host": "korriban", "kind": "qemu",
      "status": "running", "template": false, "tags": ["nixos", "opentofu"],
      "maxCpu": 4, "maxMemoryBytes": 8589934592, "uptimeSeconds": 3600
    }
  ]
}
```

`cluster` is null for a standalone host. A host that is offline has
`online: false` and null figures. Fails when the API is unreachable or refuses the
token.

### `verify-guest`

Examples: [input](examples/proxmox/verify-guest.input.json), [output](examples/proxmox/verify-guest.output.json).

Input:

```json
{
  "connection": { … }, "node": "korriban", "vmid": 210, "kind": "qemu", "name": "krb-crt-01",
  "expectRunning": true, "expectIpv4": "10.1.0.21", "waitSeconds": 180, "hostKeys": null
}
```

`kind` is the machine the controller expects at the VMID: `qemu` for a VM, `lxc` for a
container. A missing `kind` means `qemu`, which is what a controller before containers
meant. The status, configuration and addresses are read from that kind's endpoints:
`/nodes/{node}/qemu/{vmid}/…` and the QEMU guest agent for a VM,
`/nodes/{node}/lxc/{vmid}/status/current`, `/config` and `/interfaces` for a container,
whose addresses Proxmox reads from its network namespace, with no agent inside.

An attach run, which checks a machine Octopushy did not create, sends `name` and `expectIpv4` as
null and `expectRunning: false`: what it checks is the machine at the VMID, on `node`, of `kind`.

`expectIpv4` is null for plain DHCP without a declared reservation; then any non-loopback IPv4 address
reported by the QEMU guest agent, or for a container by Proxmox, satisfies the address check. The executor polls
every 5 seconds until every check passes or `waitSeconds` runs out.
For DHCP with a declared `network.reservedAddress`, that address is required,
just as the address without its prefix is required for static configuration.
The reservation itself remains externally managed.

Checks, in order: `present` (the VMID exists), `kind` (it is a guest of `kind`, reported
only when it is not, and nothing else is checked then: a machine of the other kind is
not this one), `placement` (it is on `node`), `name`, `running` (when `expectRunning`),
and `address` (an IPv4 address is reported, and `expectIpv4` is among them when set).

Output:

```json
{
  "present": true, "node": "korriban", "status": "running", "name": "krb-crt-01",
  "tags": ["octopushy", "home"], "description": "Managed by Octopushy as home/korriban/krb-crt-01.",
  "ipv4Addresses": ["10.1.0.21"],
  "checks": [
    { "name": "present", "ok": true, "detail": "VM 210 exists" },
    { "name": "address", "ok": true, "detail": "guest agent reports 10.1.0.21" }
  ]
}
```

`tags` and `description` are the machine's own (`description` from its QEMU or LXC
config). They are reported, not checked: the controller records a guest as owning its VM only
when a verified VM its approved plan created carries the tag `octopushy` and a description naming
the guest's address; see [the safety boundary](../../../docs/safety-boundary.md).

Succeeds when every check passes, fails otherwise (with the outputs still set). With
`expectRunning: false` and the VM stopped, the address check is reported as passed
with "not checked".

`hostKeys`, for a container only, also reads the SSH host keys Proxmox generated when the
controller's apply created it, once every other check has passed:

```json
"hostKeys": { "createdBy": "octopushy@pve!writer", "applyStartedSecondsAgo": 240, "applyFinishedSecondsAgo": 30, "optional": false }
```

Proxmox (`PVE::LXC::Setup`, `rewrite_ssh_host_keys`, run by `post_create_hook`) generates them
on the host and writes them into the container's root file system before it first starts,
whenever the template has `/etc/ssh`, and logs each one in the create task as
`Creating SSH host key 'ssh_host_<type>_key' - …` followed by `done: SHA256:<43> <comment>`.
The executor reads the node's clock (`GET /nodes/{node}/time`) and every task of the VMID on
`node` (`GET /nodes/{node}/tasks?vmid=…&source=all`, page by page with `start` and `limit` until a
page comes back short; it fails rather than use a history it cannot show is whole), and turns the
window, counted back from when the controller made the assignment, into the node's clock, with two
minutes either side. A task's owner is its whole principal: an archived task of an API token has
`user` and `tokenid` apart (pve-manager `PVE/API2/Tasks.pm`, `convert_token_task`), an active one
has `user@realm!token` in `user`, and a user and each of its tokens are different principals. It
takes exactly one task: a `vzcreate` whose status is `OK`, started by `createdBy`, inside the
window, with no `vzcreate`, `vzrestore`, `vzdestroy`, `vzmigrate`, `qmcreate`, `qmrestore`,
`qmdestroy` or `qmigrate` of the VMID starting after it. It reads that task's log
(`GET /nodes/{node}/tasks/{upid}/log`), and adds:

```json
{ "hostKeys": ["rsa SHA256:…", "ed25519 SHA256:…"], "hostKeysTask": "UPID:korriban:…:vzcreate:320:octopushy@pve!writer:" }
```

It fails, with the other outputs still set, when the history or the log cannot be read, when no
task or more than one qualifies, when a later task changed the VMID, or when the log shows no
key. With `optional: true`, which the controller sends when it retries the read of an earlier
creation in a run that created nothing, it passes instead, without `hostKeys` and with
`hostKeysError` saying why. A `hostKeys` that is not this object fails the input. Proxmox lists a task another user or
token started only to a token with `Sys.Audit` on `/nodes/{node}`.

### `verify-absent`

Examples: [input](examples/proxmox/verify-absent.input.json), [output](examples/proxmox/verify-absent.output.json).

Input: `{ "connection": { … }, "vmid": 210, "waitSeconds": 60 }`

Output: `{ "present": false }`. Fails if the VMID still exists when the wait ends.

### `set-protection`

Examples: [input](examples/proxmox/set-protection.input.json), [output](examples/proxmox/set-protection.output.json).

Input: `{ "connection": { … }, "node": "korriban", "vmid": 210, "kind": "qemu", "protection": false }`

Output: `{ "absent": false, "previous": true, "protection": false }`. Sets the machine's
`protection` option with `PUT /nodes/{node}/qemu/{vmid}/config`, or for `kind: lxc`
`PUT /nodes/{node}/lxc/{vmid}/config`. A missing `kind` means `qemu`, and a guest of
another kind at the VMID is refused, with nothing changed. Succeeds with
`{ "absent": true, "previous": null, "protection": null }` when the VM does not exist,
and fails when it is on another node than `node`. It is `uncertain` when the write may
have reached Proxmox, or was accepted and could not be read back, because a plain failure
tells the controller that protection did not change. Setting one option to one value is
idempotent, so a PUT that may have reached Proxmox is sent again, up to three times in all.
When none is answered, the agent reads the value back: it succeeds when Proxmox reports the
value asked for, and is `uncertain` otherwise. A PUT Proxmox rejected is not sent again.
An agent restart before the first PUT, during the reads, is `failed`; after it, `uncertain`.

The controller sends it for the `unprotect` step with `protection: false`, for the
`reprotect` step with `protection: true`, and for an attach run's `protect` step with
`protection: true`, after a person chose to attach the machine and the run's `verify-guest`
passed. It always sends the run's own `node` and `vmid`.

## `opentofu`

Runs OpenTofu in a container image (`image`), rootless, with only the attempt's
workspace and the agent's provider cache mounted. The `local` tool runtime runs a
`tofu` binary on the agent instead. The shipped agent image, Compose stack and
Proxmox installer use `local`. There the agent starts as root and runs each
attempt's tools as an unprivileged user of its own, from a fixed pool, which can
reach its workspace and nothing else of the agent's or of another attempt's; such
an agent runs as many attempts at once as the server allows, up to the pool's size.
Each attempt then has its own provider cache in its workspace. An agent that is not
root runs local tools as its own user, not sandboxed from its files, and caps local
concurrency at one attempt. Tool-written files must be regular files inside the
workspace with no other link; agent reads reject links in every path component and
enforce byte caps.

With a container runtime, the agent first pulls `image` unless the runtime has it, as a step of
its own, tried up to three times. A pull that keeps failing fails the attempt as a pull, before
OpenTofu runs. The same holds for the `ansible` executor's image. `tofu init` is tried up to
three times too, since it only fetches providers and modules and readies the local backend.
`plan`, `apply` and every other OpenTofu command run once.

Input (the same for both actions):

```json
{
  "stack": "home.korriban.krb-crt-01",
  "root": "modules/opentofu/proxmox-vm",
  "image": "ghcr.io/opentofu/opentofu:1.13.1",
  "variables": { "octopushy": { … }, "guest": { … }, "host": { … } },
  "env": { "PROXMOX_VE_ENDPOINT": "https://10.1.0.10:8006/", "PROXMOX_VE_INSECURE": "true" },
  "secretEnv": { "PROXMOX_VE_API_TOKEN": "proxmox.token" },
  "destroy": false,
  "timeoutMinutes": 60
}
```

- `timeoutMinutes` is optional, an integer from 1 to 1440, default 60. It is one
  deadline across the OpenTofu commands in an attempt, not a new allowance for
  each command. A timeout stops OpenTofu with SIGINT so it can finish the resource
  in flight and save state. After 10 seconds it escalates to SIGTERM, then after
  another 10 seconds kills the process group or container. A timed-out preview
  fails. A timed-out apply is uncertain, even if graceful shutdown exits zero,
  and includes any complete saved state. A workflow's OpenTofu stage may set
  `timeoutMinutes`; the controller includes it in both preview and apply inputs.
- `files_tar_gz` holds the repository snapshot (without `.git`); `root` is a
  directory inside it. The executor extracts it into the attempt's workspace and
  refuses entries that escape it: absolute paths, `..`, hard links, devices, and
  symbolic links that dangle or point outside the tree. (The server sends no links.)
- `env` and `secretEnv` names must start with `PROXMOX_VE_` or `TF_VAR_` and continue
  with letters, digits or `_`. The agent refuses any other name, so nothing the agent,
  OpenTofu or the container runtime reads for itself (`HOME`, `PATH`, `TF_CLI_ARGS*`,
  `DOCKER_*`, …) can be set.
- An agent run with `--require-image-digest` refuses an `image` not named by digest
  (`name:tag@sha256:<64 hex>`). It is off by default.
- The executor writes `octopushy.auto.tfvars.json` (from `variables`) and
  `octopushy_backend.tf.json` (the built-in state below) into the root, so the root must
  not declare a backend of its own.
- `env` and `secretEnv` are set for every OpenTofu command, together with
  `TF_IN_AUTOMATION=1`, `TF_INPUT=0`, and `TF_PLUGIN_CACHE_DIR`. Secret values are
  never command-line arguments: a container runtime reads them from an in-memory env
  file, or from its own environment for a value on more than one line.

### A built template's image

A guest whose template is built ([built templates](../../../docs/built-templates.md)) gets
`templateImage` in the input of both actions:

```json
"templateImage": { "sha256": "<64 hex>", "fileName": "3f2a9c1e04b7-nixos-host.qcow2", "size": 867041280 }
```

Before OpenTofu runs, the executor fetches it with `DownloadImage(attempt_id, sha256)` into
`<root>/.octopushy-images/<fileName>`, checks its size and SHA-256, and fails the attempt
if either differs. The path is relative to the root, as the state's is, so a saved plan that
names it applies from another workspace and another agent. `fileName` is a plain file name:
letters, digits, `.`, `_` and `-`. The variable `template.source` names the same file, and
the module uploads it to Proxmox itself. A file of that folder from the repository is
removed first.

### Built-in state

The controller keeps every stack's state; there is no other backend, and the input names
none. See [how it works](../../../docs/opentofu-state.md).

- The state travels on the agent channel only: an artifact `terraform.tfstate` in the
  assignment of `preview` and `apply`, an artifact of the same name in the `apply` result,
  and `AttemptStateSnapshot` messages during the apply. Its `sha256` is checked. It is
  never logged.
- A stack with no state yet still gets one: an empty seed with serial 0 and a stable
  lineage. With no state at all, OpenTofu's `local` backend drops the first resource of
  an apply from its intermediate writes (seen in 1.13.2), which is what a crash leaves.
- The executor writes it to `<workspace>/state/terraform.tfstate` and generates
  `{"terraform":{"backend":{"local":{"path":"<relative path to it>"}}}}`. The path is
  relative because the saved plan records it and applies from another workspace, and a
  container sees different absolute paths. OpenTofu needs no route to anything, so this
  works the same with every tool runtime and container network.
- `preview` returns no state. The controller ignores state from anything but the `apply`
  attempt holding the stack's lock.
- `apply` reports the state with its result whatever the outcome, because the state records
  what a failed apply did. OpenTofu writes the file when a resource finishes and at least
  20 seconds passed since its last write, as it does for remote backends. The executor
  checks the file every `poll_interval` and sends each complete new state as a snapshot;
  the newest replaces any not sent yet. An agent that restarts during an apply adds the state in the workspace to the
  `uncertain` result it reports.
- When OpenTofu cannot write the backend file it leaves `errored.tfstate` in the root, and
  the executor reports that instead, because it is the only copy of what the apply did. A
  file of that name from the repository is removed before OpenTofu runs. If that file is
  incomplete, no state is reported, because the backend file is out of date. If OpenTofu
  prints the line `Error: Failed to persist state to backend` and the file is missing, which
  it can be even when OpenTofu says it wrote it, the attempt is `uncertain`. So is an apply
  that exits with anything but 0 or 1, such as one that was killed.
- States over 32 MiB are not sent. An apply that started and returns no state is `uncertain`,
  whatever it reported.
- `AttemptStarted` means the executor ran. An attempt that finished without running, such as
  one cancelled while queued, sends no `AttemptStarted`.

### `preview`

Examples: [input](examples/opentofu/preview.input.json), [output](examples/opentofu/preview.output.json).

Runs `init`, then `plan -detailed-exitcode -out=…` (with `-destroy` when `destroy`
is true).

Output:

```json
{
  "hasChanges": true,
  "changes": [
    {
      "address": "proxmox_virtual_environment_vm.guest", "type": "proxmox_virtual_environment_vm",
      "name": "guest", "actions": ["create"]
    }
  ],
  "counts": { "create": 1, "update": 0, "delete": 0, "replace": 0 },
  "toolVersion": "1.13.1"
}
```

`changes` comes from `tofu show -json` of the saved plan and leaves out `no-op` and
`read` actions. A replace has the actions `["delete", "create"]` or
`["create", "delete"]` and counts as `replace`, not as `delete`. The JSON plan itself
is not logged, because it can hold configuration values, and nothing of it is returned
but what this section names; the only configuration values among that are a VM's
`attributes`, and never a sensitive one.

A change also carries `actionReason`, OpenTofu's `action_reason`, when the plan gives
one, such as `replace_because_tainted`. A change to a
`proxmox_virtual_environment_vm` that exists carries `vmId` and `node`, the `vm_id` and
`node_name` its state holds. The controller lifts a provision run's protection only for
a delete or replace whose `vmId` and `node` are the guest's own, so an agent that leaves
them out never gets that VM's protection lifted, and the apply fails on it as before.

Every change carries `importing`: true when OpenTofu adopts an existing object into the
state (`change.importing` in the JSON plan). An import is listed even when its actions
are `["no-op"]`; it is not counted. The controller refuses any plan with an import.

A change to a resource of a Proxmox provider, one whose type starts with `proxmox_` or
whose `provider_name` ends in `/proxmox`, carries `proxmox: true` and, in `targets`,
every VM and node it names, from both `before` and `after`. A target has `vmId`, `node`,
or both. They come from the top-level attributes `vm_id`, `vmid` and `container_id`
(each a target of its own), `node_name`, `node` and `target_node`, and from guests named
inside `resource_id` or `path` (`vm:100`, `ct:100`, `qemu/100`, `lxc/100`, `/vms/100`).
`targetUnknown: true` says one of those attributes is not known until apply. Absent
fields stay off the wire.

```json
{
  "address": "proxmox_virtual_environment_firewall_options.vm",
  "type": "proxmox_virtual_environment_firewall_options", "name": "vm",
  "actions": ["create"], "importing": false, "proxmox": true,
  "targets": [{ "vmId": 310, "node": "korriban" }]
}
```

A change to a `proxmox_virtual_environment_vm` carries, in `attributes`, each of a few
of its attributes that the change sets to something else, so a person can see what the
plan does before approving it. Only these are read, from bpg/proxmox's blocks, which
`tofu show -json` holds as lists:

| `name`                     | read from                                        |
|----------------------------|--------------------------------------------------|
| `cpu.cores`, `cpu.sockets` | `cpu[0].cores`, `cpu[0].sockets`                 |
| `memory.dedicated`         | `memory[0].dedicated` (MiB)                      |
| `disk.<interface>.size`    | the `disk` entry with that `interface` (GiB)     |
| `tags`                     | `tags`, sorted                                   |
| `network_device.<i>.bridge`| `network_device[i].bridge`                       |

An attribute has `name`, `before` and `after`. A side that does not exist, such as
`before` of a create, is absent. A value is a number, a string, a bool, or for `tags` a
list of strings; an attribute with any other value is left out. When `before_sensitive`
or `after_sensitive` marks the value, a parent of it or anything inside it, the
attribute carries `sensitive: true` and neither value. When `after_unknown` marks it,
`after` is absent and the attribute carries `unknown: true`. A change to any other type
carries no `attributes`.

```json
{
  "address": "proxmox_virtual_environment_vm.guest",
  "type": "proxmox_virtual_environment_vm", "name": "guest",
  "actions": ["update"], "vmId": 210, "node": "korriban", "importing": false, "proxmox": true,
  "targets": [{ "vmId": 210, "node": "korriban" }],
  "attributes": [
    { "name": "memory.dedicated", "before": 4096, "after": 8192 },
    { "name": "disk.scsi0.size", "before": 32, "after": 64 },
    { "name": "tags", "before": ["octopushy"], "after": ["agents", "octopushy"] }
  ]
}
```

The controller refuses, before approval, a plan whose Proxmox change with a `create`,
`update` or `delete` action names a VM other than the run's own, names none and is not
of a type that never acts on a VM, or has `targetUnknown`; see
[the safety boundary](../../../docs/safety-boundary.md). So a summary that leaves
targets out fails closed.

When `hasChanges` is true, the result carries the artifact `plan.tar.gz`, holding
`plan.bin` and the root's `.terraform.lock.hcl` after init. A root without providers
has no lock file; then the archive holds only `plan.bin`.

### `apply`

Examples: [input](examples/opentofu/apply.input.json), [output](examples/opentofu/apply.output.json).

The assignment carries the artifact `plan.tar.gz` from the preview. The executor
restores `.terraform.lock.hcl` into the root before `init` (then `-lockfile=readonly`),
runs `apply` on `plan.bin`, then `output -json`. If only `output -json` fails, the
attempt still succeeds, with empty outputs and a logged warning, because the change
was made.

Output:

```json
{ "outputs": { "vm_id": 210, "ipv4_addresses": [["10.1.0.21"]] }, "sensitiveOutputs": [] }
```

Sensitive outputs are listed by name in `sensitiveOutputs` and left out of
`outputs`. A failed apply is `failed`; OpenTofu's state records what it did, and the
next plan shows what is left. An apply interrupted by an agent restart is reported
as `uncertain` once the agent is back, or `failed` if the restart came before
`tofu apply` started, as during the image pull or `tofu init` (see [Restarts](#restarts)).

## `ansible`

Runs a repository's playbooks against one guest over SSH. See
[configuring a guest](../../../docs/guest-configuration.md). The container image's
entrypoint, and the `local` runtime's `--ansible-binary`, is `octopushy-ansible`, which
takes `ansible-playbook` arguments. It is not advertised if that program does not run.
Its image is pulled as for `opentofu`. A playbook run is never repeated.

Input (the same for both actions, except as noted):

```json
{
  "image": "docker.io/skorcius/octopushy:ansible-2.21.5-0123456789ab",
  "root": "modules/ansible/machine-tools",
  "action": "configure",
  "playbook": "configure.yml",
  "prepare": "prepare.yml",
  "prepared": null,
  "host": { "name": "krb-app-01", "address": "10.1.0.31", "port": 22, "user": "ops", "hostKey": "ssh-ed25519 AAAA…" },
  "vars": { "machine_tools_channel": "stable" },
  "approvedVars": {},
  "secretVars": { "machine_tools_token": "ansible.var.machine_tools_token" },
  "secretFiles": {},
  "sshKey": "ansible.ssh-key",
  "context": { "address": "home/korriban/krb-app-01", "commit": "…", "action": "configure", "run": "…" },
  "guestDirectory": "labs/home/proxmox/korriban/guests/krb-app-01",
  "outcomes": ["deferred"],
  "timeoutMinutes": 180,
  "manifest": { }
}
```

- `files_tar_gz` holds the repository snapshot, as for `opentofu`.
- `hostKey` is the pin, one `type base64 [comment]` per line. The executor writes
  `known_hosts` from it. It is the value of a plain store entry, so it travels in the input.
  The executor never scans a host.
- With `hostKeyFingerprints: true`, `hostKey` is instead a container's pin by fingerprint:
  one `type SHA256:<43>` per line, `type` being `rsa`, `ecdsa` or `ed25519`, as its create task
  logged them (see `verify-guest`). `known_hosts` stays empty, and ssh gets
  `KnownHostsCommand` (OpenSSH 8.5 or later) with `%I %H %f %t %K`: a short script that prints a
  `known_hosts` line for the key the server presented only when that key's SHA-256 fingerprint
  is pinned, and prints nothing otherwise. `StrictHostKeyChecking=yes` then accepts that one key
  and refuses any other, as it would with the key in the file: a fingerprint names exactly one
  key. `HostKeyAlgorithms` is limited to the pinned types and `FingerprintHash` is `sha256`.
- `vars`, `approvedVars`, `secretVars`, `secretFiles` and the keys of a prepared document may not
  start with `ansible_` or `octopushy`, in any case.
- Extra vars are, in order: `vars`, prepared values, `approvedVars`, the generated connection,
  secrets. The connection sets `ansible_host`, `ansible_port`, `ansible_user`,
  `ansible_host_key_checking: true`, `ansible_ssh_args`, the `ssh`, `scp` and `sftp` executables,
  and `octopushy`.
- No `--check`, `--tags`, `--limit` or `--start-at-task` is ever passed.
- Outputs of a failed or uncertain run never hold a task's result.
- `expectRefused`, on `run` only, names a secret holding keys that were removed, one after another.
  The playbook runs once with each key alone, at `LogLevel=VERBOSE`, and each time nothing may reach
  the guest, the last thing `ssh` reports must be `<user>@<address>: Permission denied (…).`, and it
  must not report that it authenticated. That report comes before a session starts, so a forced
  command cannot take it back. Then it runs with `sshKey`, which has to log in. Only then does the
  run succeed, with the number of keys in `refusedKeys` in its outputs. Anything else is a failure. From the third key on, runs are spaced so that `PerSourcePenalties` does not block the
  address.

### `preview`

Examples: [input](examples/ansible/preview.input.json), [output](examples/ansible/preview.output.json).

Read-only. Carries no secrets and no `sshKey`, and does not contact the guest. The agent's
`--tool-env` variables, which are the operator's and not the assignment's, reach it as they
reach every tool. Runs
`--version`, `--syntax-check` and `--list-tasks`, with `(secret)` standing in for each secret,
then the `prepare` playbook locally, if there is one, with `OCTOPUSHY_PREPARED_FILE` set. The
file must hold a JSON object of at most 256 KiB. `prepared` in the input supplies an earlier
run's values instead, and setting it with `prepare` is refused.

Output, and the content of the artifact `preview.json`:

```json
{
  "schemaVersion": 1,
  "action": "configure",
  "playbook": "configure.yml",
  "tasks": ["playbook: configure.yml", "  play #1 (all): Configure the machine"],
  "prepared": { "machine_tools_release": "2.0.0" },
  "toolVersion": "ansible-playbook [core 2.21.5]",
  "hostKeyFingerprints": ["ssh-ed25519 SHA256:…"],
  "manifest": { }
}
```

The controller records the artifact's SHA-256 as `planSha256`, which the approval names.

### `run`

Examples: [input](examples/ansible/run.input.json), [output](examples/ansible/run.output.json), [with an outcome](examples/ansible/run.output.outcome.json), [with reports](examples/ansible/run.output.reports.json), [with a disk report](examples/ansible/run.output.disk.json).

**Mutating and not normally cancellable.** The assignment carries `preview.json`, whose SHA-256 is
checked, and the secrets `ansible.ssh-key`, `ansible.var.<name>` and `ansible.file.<name>`. They
reach `octopushy-ansible` on stdin as `{"sshKey", "secretVars", "secretFiles"}`, never in argv,
the environment or the workspace. A secret file's extra var holds its path.

```json
{
  "exitCode": 0, "tasks": 12,
  "recap": { "ok": 11, "changed": 3, "unreachable": 0, "failures": 0, "skipped": 1, "rescued": 0, "ignored": 0 },
  "failedTask": null, "unreachableTask": null, "outcome": null, "detail": null
}
```

The result comes from the exit status and the recap of the `octopushy_recap` callback. A task's
name can hold a secret, so the recap stays in memory until the playbook ends, when the
callback writes one line to stderr, `octopushy-recap: {…}`. The agent holds that line back
from the log, parses it as written, then masks its text and cuts it to 1024 characters.

| What happened | Outcome |
|---|---|
| Exit 0 | `succeeded` |
| `set_stats` set a declared `octopushy_outcome`, and no task was unreachable | `succeeded`, with `outcome` and `detail` |
| Either of the two above, and `set_stats` set `octopushy_reports` | as above, with `reports` |
| Either of the two above, and `set_stats` set `octopushy_disk` | as above, with `disk` |
| `octopushy_outcome` is not declared | `failed`, without repeating it |
| A task failed, and the recap was written | `failed`, naming the task |
| Exit 78, 125, 126 or 127 with no recap: the tool never ran | `failed` |
| ssh never connected on the first task: refused host key, refused login, no route | `failed` |
| The guest was lost after that, even after an outcome or in a task the play ignored | `uncertain` |
| Killed, or ended any other way without a recap | `uncertain` |
| Past `timeoutMinutes`, which is stopped with SIGTERM | `uncertain` |

`reports` is what the playbook set as `octopushy_reports`: a mapping of names to texts, such as a
certificate's fingerprint, which the controller keeps for the guest and gives to its peers. The
callback keeps at most 8, each name at most 64 bytes and each value at most 256 bytes as JSON
writes them, and leaves out whatever is not a text, whole. The agent then leaves out every entry
that masking would change, so a value holding a secret is never reported, and reports none from a
run that failed or is uncertain. The controller keeps only names the workflow declares under
`reports`, whose pattern matches the whole value.

`disk` is an optional structured disk report the playbook set as `octopushy_disk`: a bounded JSON
object describing the guest's filesystem usage, reclaimable categories, kept guard totals, and
largest entries. The callback keeps at most 8 KiB on the recap line, trimming path lists if needed.
The agent masks every string inside it and drops `disk` on any failed or uncertain run.

The input's `context`, the `octopushy` var, carries `peers` when the guest's workflow names peers:
by guest id, the `address` its setup connects to, and the `reports` it made over a connection to
that address. It is fixed when the run is made and is in the preview's `manifest`, so the approval
covers it.

An attempt interrupted by an agent restart is `uncertain` once the playbook has started, as
for other mutating actions, and `failed` before, as during the image pull. A run the controller
sends as a read, `mutating` false, is `failed` either way (see [Restarts](#restarts)).
With the `local` runtime the agent removes `/tmp/octopushy-attempt-<id>` afterwards, and on
restart for attempts it lost. When the attempt has a user of its own, that folder is
`/tmp/octopushy-secrets/<id>`, made by the agent for that user alone.

## `nix`

Builds a flake output: a built template's image. The agent advertises `nix` only when the
tool runtime is `local`, `nix --version` works, and the file system holding the Nix store
has at least `OCTOPUSHY_NIX_MIN_FREE_GB` free (20 by default). That is how a small agent
stays out of builds without labels. An agent running as root builds as the store's owner, never
root, one build at a time, and uploads only a regular file of that user's in the store.

### `build`

Examples: [input](examples/nix/build.input.json), [output](examples/nix/build.output.json).

Input:

```json
{
  "key": "<64 hex: the build key>",
  "flake": "modules/nixos",
  "output": "base-image",
  "system": "x86_64-linux",
  "lock": "templates/nixos-base/flake.lock"
}
```

- `files_tar_gz` holds the run bundle: the lab repository at the revision with the workflows
  repository's `workflows/` and `modules/` at the resolved release, as for a run. `flake` and
  `lock` are paths inside it; `lock` is optional.
- With `lock`, the executor copies it over `<flake>/flake.lock` first. It then runs
  `nix build --no-update-lock-file --no-link --print-out-paths path:<flake>#packages.<system>.<output>`
  with `TMPDIR` on the agent's state volume, never on `/tmp`. A lock whose inputs do not
  match the flake fails the build; nothing re-locks.
- The output path must be a regular file, or a folder holding exactly one regular file
  ending in `.qcow2`, `.raw` or `.img`. That file is the image.
- The executor sends it with `UploadImage` and waits for `ImageUploaded`, whose SHA-256 must
  match its own. The image then leaves the agent: the store keeps it only as a cache, and
  after each build the executor runs `nix store gc` when the store is above
  `OCTOPUSHY_NIX_STORE_MAX_GB` (40 by default).
- A build connects to the binary cache and to what the flake fetches, never to the lab.
  It gets no secrets.

Output:

```json
{ "sha256": "<64 hex>", "size": 867041280, "fileName": "nixos-host.qcow2", "outPath": "/nix/store/…" }
```
