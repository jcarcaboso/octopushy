import type { Agent, GuestSummary, InstallationSummary, MissingVariable, ObservedHost, Repository, ServiceSummary } from "../api/types";
import { statusStyle } from "../components/status";
import { causes, isProblem, problemStatuses, runProblemStatuses, type HealthState, type MachineEntry, type NodeEntry, type ServiceEntry } from "./inventory";
import { paths } from "./paths";
import { canWake } from "./wake";
import { nodeId } from "./capacity";

/**
 * Down now: what is wrong at this moment, worked out from the inventory's checks and statuses (lib/inventory's
 * `buildTree`), the agents, the keys nobody set and the repository. Never from notifications. One row per thing,
 * services first, then machines, nodes, agents, keys and the repository; a thing that is down because something
 * under which it runs is down is folded into that thing's row.
 */

export type DownKind = "service" | "machine" | "node" | "agent" | "variable" | "repo";

/** The one thing to do about a row. Each is something the app can already do. */
export type DownAction =
  | { kind: "run"; label: "Open run"; runId: string }
  | { kind: "deploy"; label: "Deploy"; serviceId: string; name: string }
  | { kind: "wake"; label: "Wake"; installationId: string; host: ObservedHost }
  | { kind: "sync"; label: "Sync again" }
  | { kind: "link"; label: string; to: string };

export interface DownRow {
  key: string;
  kind: DownKind;
  name: string;
  /** A status from components/status.ts, which gives the row its icon, word and tone. */
  status: string;
  /** Another word than the status's own, such as "Fetch failed". */
  label?: string;
  /** What is wrong, in a few words. */
  cause: string;
  /** Since when, as the API gives it; null when nothing says. */
  since: string | null;
  action: DownAction | null;
  /** Where the row's name leads: the thing's side panel. */
  to: string | null;
  /** What is down with it and needs nothing of its own: an offline node's machines and agents. */
  carried: string[];
  /** Things under it that need a decision of their own, such as a machine with an uncertain run. */
  children: DownRow[];
  service?: ServiceSummary;
  machine?: GuestSummary;
}

export interface DownInput {
  nodes: NodeEntry[];
  /** The uptime checks' own word on whether any connected agent answers them; false means nothing is checked. */
  checking?: boolean;
  agents?: Agent[];
  missing?: MissingVariable[];
  repository?: Repository;
}

const order: DownKind[] = ["service", "machine", "node", "agent", "variable", "repo"];

/** A node that does not answer: its own checks are all down, or Proxmox says it is not online. */
export const nodeOffline = (node: NodeEntry) => node.liveness === "down" || node.host.online === false;

/** A machine can take a deploy or an action now: its node answers, it is managed, valid, running and not busy with a run. */
export function machineCanRun(machine: MachineEntry, node: NodeEntry): boolean {
  const g = machine.guest;
  return !nodeOffline(node) && g.lifecycle === "active" && g.valid && !g.activeRun && g.observed?.status === "running";
}

export interface NodeState {
  /** Which of the node's states it is: what decides the one action that fixes it. */
  reason: "offline" | "invalid" | "trust" | "observation" | "checks" | "unobserved" | "up";
  /** A status from components/status.ts. */
  status: string;
  /** The word to show where it differs from the status's own. */
  label?: string;
  /** What is wrong, in a few words; null when fine. */
  cause: string | null;
  /** Something is wrong: not up and not merely waiting for its first observation. */
  wrong: boolean;
}

/**
 * A node's state, in this order: offline, an installation.yaml that does not validate, endpoints waiting for trust, a
 * failed observation, its checks, not observed yet, else up. Nodes, Home and Down now all say it this way.
 */
export function nodeStateOf(node: NodeEntry): NodeState {
  const { installation, host } = node;
  const check = node.checks.find((c) => c.status === "down") ?? null;
  const wrong = (reason: NodeState["reason"], status: string, cause: string | null, label?: string): NodeState => ({ reason, status, label, cause, wrong: true });
  if (nodeOffline(node)) return wrong("offline", "offline", check ? `${check.url} does not answer` : (installation.observeError ?? "Proxmox says it is not online"));
  if (!installation.valid) return wrong("invalid", "invalid", "Its installation.yaml does not validate");
  if (installation.trust.untrusted.length > 0) {
    return wrong("trust", "awaiting-approval", installation.managed ? "Plans, applies and observations wait until you trust it" : "Observations wait until you trust it", "Needs trust");
  }
  if (installation.observeError !== null) return wrong("observation", "degraded", installation.observeError, "Observation failed");
  if (node.state.health !== "fine") return wrong("checks", node.state.cause === causes.down ? "down" : "degraded", node.state.reason);
  if (host.online === null) return { reason: "unobserved", status: "pending", label: "Not observed yet", cause: null, wrong: false };
  return { reason: "up", status: "up", label: "Online", cause: null, wrong: false };
}

/** A machine whose own checks are all down. */
const machineDown = (machine: MachineEntry) => machine.liveness === "down";

/** The worst state's rank, so failures come before what is only slow or degraded. */
const rank = (status: string) => ({ fail: 0, caution: 1, wait: 2, live: 3, idle: 4, ok: 5 })[statusStyle(status).state];

const runWords: Record<string, string> = { failed: "failed", blocked: "is blocked", uncertain: "is uncertain" };

/** The status a not-fine state shows with: Down for checks that do not answer, Degraded for some, else the deploy status. */
function statusOf(state: HealthState): string {
  if (state.cause === causes.down) return "down";
  if (state.cause === causes.degraded) return "degraded";
  return state.cause ?? "failed";
}

/** What is wrong, in a few words: the run and what it says, or the link and its answer. */
function causeOf(state: HealthState, own: { statusDetail: string | null }): string {
  if (state.run) {
    const verb = runWords[state.run.status] ?? statusStyle(state.run.status).word.toLowerCase();
    return [`Run #${state.run.number} ${verb}`, state.run.detail].filter(Boolean).join(": ");
  }
  if (state.check) {
    const answer = state.check.detail ? `answers ${state.check.detail}` : "does not answer";
    return state.cause === causes.degraded ? (state.reason ?? `${state.check.url} ${answer}`) : `${state.check.url} ${answer}`;
  }
  return state.reason ?? own.statusDetail ?? statusStyle(statusOf(state)).word;
}

/** A run is where a failed, blocked or uncertain deploy is dealt with. */
const runAction = (state: HealthState): DownAction | null =>
  state.run && runProblemStatuses.includes(state.run.status) ? { kind: "run", label: "Open run", runId: state.run.id } : null;

function serviceRow(entry: ServiceEntry, canDeploy: boolean): DownRow {
  const { service, state } = entry;
  const deploy: DownAction | null =
    canDeploy && service.valid && !service.activeRun ? { kind: "deploy", label: "Deploy", serviceId: service.id, name: service.name } : null;
  const run = runAction(state);
  return {
    key: `service:${service.id}`,
    kind: "service",
    name: service.name,
    status: statusOf(state),
    cause: causeOf(state, service),
    since: state.since,
    // A failed run is opened first; a link that does not answer, or an invalid definition, is deployed again.
    action: run ?? (state.cause === "invalid" ? null : deploy),
    to: paths.servicePeek(service.id),
    carried: [],
    children: [],
    service,
  };
}

/**
 * Proxmox no longer lists the machine at its VMID (gone), or lists it on another node (moved). As on the Machines list,
 * a deploy status that is a problem comes first, and this before what its checks say.
 */
const driftOf = (guest: GuestSummary) => (guest.drift && !problemStatuses.includes(guest.status) ? guest.drift : null);

function machineRow(entry: MachineEntry, carried: string[] = [], children: DownRow[] = []): DownRow {
  const { guest, state } = entry;
  const drift = driftOf(guest);
  const accept: DownAction | null =
    drift?.kind === "moved" && drift.observedHost
      ? { kind: "link", label: "Accept placement", to: `${paths.machineChange(guest.id)}?host=${encodeURIComponent(drift.observedHost)}` }
      : null;
  return {
    key: `machine:${guest.id}`,
    kind: "machine",
    name: guest.name,
    status: drift ? (drift.kind === "moved" ? "moved" : "gone") : statusOf(state),
    cause: drift ? drift.detail : causeOf(state, guest),
    since: drift ? drift.observedAt : state.since,
    // A machine that is gone is dealt with on its page: planned again, or removed.
    action: drift ? (accept ?? { kind: "link", label: "Open", to: paths.machine(guest.id) }) : runAction(state),
    to: paths.machinePeek(guest.id),
    carried,
    children,
    machine: guest,
  };
}

/** A machine or service under something down that still needs a decision of its own: a run that failed, is blocked or is uncertain. */
const ownDecision = (state: HealthState) => Boolean(state.run && runProblemStatuses.includes(state.run.status));

function wakeAction(installation: InstallationSummary, host: ObservedHost): DownAction | null {
  return canWake(host, installation.observeError !== null) ? { kind: "wake", label: "Wake", installationId: installation.id, host } : null;
}

/** Where a key nobody set is used, matched against the addresses in the tree: the most specific thing that uses it. */
function ownerOf(usedBy: string[], nodes: NodeEntry[]) {
  for (const address of usedBy) {
    const tail = (a: string) => address === a || a.endsWith(`/${address}`);
    for (const node of nodes) {
      for (const machine of node.machines) {
        const service = machine.services.find((s) => tail(s.service.address));
        if (service) return { node, machine, service };
        if (tail(machine.guest.address)) return { node, machine, service: null };
      }
    }
    const node = nodes.find((n) => tail(n.installation.address));
    if (node) return { node, machine: null, service: null };
  }
  return null;
}

const firstLine = (text: string) => text.split("\n").find((line) => line.trim())?.trim() ?? text;

/** The queue, in its order. See the comment at the top of this file. */
export function downNow({ nodes, checking = true, agents = [], missing = [], repository }: DownInput): DownRow[] {
  const rows: DownRow[] = [];
  const has = new Set<string>();
  const push = (row: DownRow) => {
    rows.push(row);
    has.add(row.key);
  };
  // Agents that run on a machine, by the machine's address, so a row that carries the machine carries its agent too.
  const agentsOn = (address: string) => agents.filter((a) => !a.connected && !a.disabled && a.guest?.address === address);
  const folded = new Set<string>();

  for (const node of nodes) {
    const offline = nodeOffline(node);
    for (const machine of node.machines) {
      if (offline) {
        // The node's row carries it: nothing of its own unless a run waits on a decision.
        agentsOn(machine.guest.address).forEach((a) => folded.add(a.id));
        continue;
      }
      if (machineDown(machine)) {
        const carried = machine.services.filter((s) => !ownDecision(s.state)).map((s) => s.service.name);
        const children = machine.services.filter((s) => ownDecision(s.state)).map((s) => serviceRow(s, false));
        const agentNames = agentsOn(machine.guest.address).map((a) => a.name);
        agentsOn(machine.guest.address).forEach((a) => folded.add(a.id));
        push(machineRow(machine, [...carried, ...agentNames], children));
        continue;
      }
      if (isProblem(machine.state.health) || driftOf(machine.guest)) push(machineRow(machine));
      // Deploy only where the command bar would offer it: a machine observed running, valid and not busy with a run.
      const canDeploy = machineCanRun(machine, node);
      for (const service of machine.services) {
        if (isProblem(service.state.health)) push(serviceRow(service, canDeploy));
      }
    }
    if (offline) {
      const own = node.machines.filter((m) => ownDecision(m.state));
      const carried = node.machines.filter((m) => !own.includes(m)).map((m) => m.guest.name);
      const agentNames = node.machines.flatMap((m) => agentsOn(m.guest.address).map((a) => a.name));
      const check = node.checks.find((c) => c.status === "down") ?? null;
      const since = check?.since ?? null;
      push({
        key: `node:${node.key}`,
        kind: "node",
        name: node.host.name,
        status: "offline",
        cause: check ? `${check.url} does not answer` : (node.installation.observeError ?? "Proxmox says it is not online"),
        since,
        action: wakeAction(node.installation, node.host),
        to: paths.nodePeek(nodeId(node)),
        carried: [...carried, ...agentNames],
        children: own.map((m) => machineRow(m)),
      });
    } else {
      // What Nodes says is wrong with it: an installation.yaml that does not validate, trust, an observation, its checks.
      const said = nodeStateOf(node);
      const id = nodeId(node);
      // The one thing that leads to fixing it: its issues, its trust, or its panel, where Observe now is.
      const fix: Partial<Record<NodeState["reason"], DownAction>> = {
        invalid: { kind: "link", label: "Issues", to: `${paths.node(id)}#issues` },
        trust: { kind: "link", label: "Trust", to: `${paths.node(id)}#trust` },
        observation: { kind: "link", label: "Open", to: paths.nodePeek(id) },
      };
      if (said.wrong) {
        push({
          key: `node:${node.key}`,
          kind: "node",
          name: node.host.name,
          status: said.status,
          label: said.label,
          cause: said.cause ?? statusStyle(said.status).word,
          since: said.reason === "observation" ? node.installation.observeErrorAt : said.reason === "checks" ? node.state.since : null,
          action: fix[said.reason] ?? null,
          to: paths.nodePeek(id),
          carried: [],
          children: [],
        });
      }
    }
  }

  // Nothing answers uptime checks: "up" would then mean only that nothing was asked.
  if (!checking) {
    push({
      key: uptimeOff,
      kind: "agent",
      name: "Uptime",
      status: "not-checking",
      cause: "No connected agent answers uptime checks, so nothing is checked",
      since: null,
      action: { kind: "link", label: "Agents", to: paths.agents },
      to: paths.agents,
      carried: [],
      children: [],
    });
  }

  for (const agent of agents) {
    if (agent.connected || agent.disabled || folded.has(agent.id)) continue;
    push({
      key: `agent:${agent.id}`,
      kind: "agent",
      name: agent.name,
      status: "offline",
      cause: agent.lastSeenAt ? "Not connected" : "Never connected",
      since: agent.lastSeenAt,
      action: { kind: "link", label: "Agents", to: paths.agents },
      to: paths.agents,
      carried: [],
      children: [],
    });
  }

  // A key a definition asks for and nobody set: the next run that needs it fails. On the thing that uses it, unless that
  // thing already has a row, which then says the worse.
  for (const key of missing) {
    if (key.key.startsWith("system/")) continue;
    const owner = ownerOf(key.usedBy, nodes);
    const cause = `${key.key} is not set`;
    // Set opens the key's Set form in the Vault.
    const set: DownAction = { kind: "link", label: "Set", to: paths.credentialPeek(key.key) };
    if (owner?.service) {
      const row: DownRow = { ...serviceRow(owner.service, false), status: "not-set", cause, since: null, action: set };
      if (!has.has(row.key)) push(row);
    } else if (owner?.machine) {
      const row: DownRow = { ...machineRow(owner.machine), status: "not-set", cause, since: null, action: set, carried: [], children: [] };
      if (!has.has(row.key)) push(row);
    } else if (owner) {
      const key = `node:${owner.node.key}`;
      if (!has.has(key))
        push({ key, kind: "node", name: owner.node.host.name, status: "not-set", cause, since: null, action: set, to: paths.nodePeek(nodeId(owner.node)), carried: [], children: [] });
    } else {
      // Named by its last part, which says what it is; the whole key and who uses it are the cause.
      const used = key.usedBy.length > 0 ? `used by ${key.usedBy.join(", ")}` : "referenced";
      push({ key: `variable:${key.key}`, kind: "variable", name: key.key.split("/").pop() || key.key, status: "not-set", cause: `${key.key}, ${used}`, since: null, action: set, to: paths.credentialPeek(key.key), carried: [], children: [] });
    }
  }

  if (repository?.url && repository.lastFetchError && !repository.sync) {
    push({
      key: "repo",
      kind: "repo",
      name: "Repository",
      status: "failed",
      label: "Fetch failed",
      cause: firstLine(repository.lastFetchError),
      since: null,
      action: { kind: "sync", label: "Sync again" },
      to: paths.repository,
      carried: [],
      children: [],
    });
  }

  // The revision the lab is read from does not validate: what the definitions say is not what runs.
  const revision = repository?.revision;
  if (revision && !revision.valid) {
    push({
      key: "repo:revision",
      kind: "repo",
      name: "Repository",
      status: "invalid",
      label: "Revision invalid",
      cause: [`${revision.commit.slice(0, 7)} does not validate`, revision.subject].filter(Boolean).join(": "),
      since: revision.loadedAt,
      action: { kind: "link", label: "Issues", to: paths.repository },
      to: paths.repository,
      carried: [],
      children: [],
    });
  }

  // Kinds in their order; in a kind, what failed before what is slow; otherwise as the tree has them.
  return rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => order.indexOf(a.row.kind) - order.indexOf(b.row.kind) || rank(a.row.status) - rank(b.row.status) || a.i - b.i)
    .map(({ row }) => row);
}

/** The key of the row that says nothing checks uptime. */
export const uptimeOff = "uptime";

/** The pill's tone: red when anything failed or is down, else caution. */
export const worstTone = (rows: DownRow[]): "fail" | "caution" =>
  rows.some((r) => statusStyle(r.status).state === "fail") ? "fail" : "caution";

/** How long ago, in the fewest characters: "42 s", "3 min", "5 h", "2 d". */
export function formatAge(value: string | null | undefined, now = Date.now()): string | null {
  if (!value) return null;
  const ms = Math.max(0, now - new Date(value).getTime());
  if (Number.isNaN(ms)) return null;
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h`;
  return `${Math.round(ms / 86_400_000)} d`;
}
