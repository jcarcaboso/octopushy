import { plural } from "./format";
import type {
  GuestSummary, InstallationSummary, Inventory, ObservedGuest, ObservedHost, RunSummary, ServiceSummary, Uptime, UptimeCheck,
} from "../api/types";

/** What the checks of something say together. `none`: nothing checks it; `pending`: no answer yet. */
export type Liveness = "up" | "degraded" | "down" | "pending" | "none";

/** The span an uptime percentage covers. */
export type UptimeWindow = "day" | "week" | "month";

export const windows: { value: UptimeWindow; label: string }[] = [
  { value: "day", label: "24h" },
  { value: "week", label: "7d" },
  { value: "month", label: "30d" },
];

/** One state for an item from its checks and its deploy status, worst first: see `healthRank`. */
export type Health = "problem" | "degraded" | "waiting" | "fine";

export const healthRank: Record<Health, number> = { problem: 0, degraded: 1, waiting: 2, fine: 3 };

/** The worse of two states. */
export const worse = (a: Health, b: Health): Health => (healthRank[a] <= healthRank[b] ? a : b);

/** Deploy statuses that mean the item is not what its definition says, whatever its checks answer. */
export const problemStatuses: readonly string[] = ["failed", "blocked", "uncertain", "invalid", "missing"];
/** The deploy status that waits for the operator. */
export const waitingStatus = "awaiting-approval";
/** Deploy statuses whose run is where they are dealt with. */
export const runProblemStatuses: readonly string[] = ["failed", "blocked", "uncertain"];

/** What decided a state that is not fine, besides a deploy status: a check that is down, or checks of which some are. */
export const causes = { down: "down", degraded: "degraded" } as const;

export interface HealthState {
  health: Health;
  /** `causes.down`, `causes.degraded`, or the deploy status; null when fine. */
  cause: string | null;
  /** A short line on what is wrong, from the check or the run; null when fine. */
  reason: string | null;
  /** Since when: the check's since, or the run's time. */
  since: string | null;
  /** The check that is down, when a check decided it. */
  check: UptimeCheck | null;
  /** The run behind a deploy status, when one decided it. */
  run: RunSummary | null;
}

/** What tells a guest's or a service's deploy state. */
export interface Deployed {
  status: string;
  statusDetail: string | null;
  activeRun: RunSummary | null;
  lastRun: RunSummary | null;
}

/** An item's state with everything under it, worst first, and how many items under it are in each state that is not fine. */
export interface Rollup {
  health: Health;
  problem: number;
  degraded: number;
  waiting: number;
}

export interface ServiceEntry {
  key: string;
  service: ServiceSummary;
  checks: UptimeCheck[];
  liveness: Liveness;
  state: HealthState;
}

export interface MachineEntry {
  key: string;
  guest: GuestSummary;
  checks: UptimeCheck[];
  liveness: Liveness;
  state: HealthState;
  /** The worst of the machine and its services, and what is wrong in the services. */
  rolled: Rollup;
  services: ServiceEntry[];
}

export interface UnmanagedEntry {
  key: string;
  guest: ObservedGuest;
}

export interface NodeEntry {
  key: string;
  installation: InstallationSummary;
  host: ObservedHost;
  checks: UptimeCheck[];
  liveness: Liveness;
  state: HealthState;
  /** The worst of the node, its machines and their services, and what is wrong under it. */
  rolled: Rollup;
  machines: MachineEntry[];
  unmanaged: UnmanagedEntry[];
}

/** What several checks say together: all up, all down, or some of each. Answers outweigh checks still waiting for one. */
export function livenessOf(checks: UptimeCheck[]): Liveness {
  if (checks.length === 0) return "none";
  const answered = checks.filter((c) => c.status !== "pending");
  if (answered.length === 0) return "pending";
  const down = answered.filter((c) => c.status === "down").length;
  return down === 0 ? "up" : down === answered.length ? "down" : "degraded";
}

const runVerbs: Record<string, string> = {
  failed: "failed",
  blocked: "is blocked",
  uncertain: "is uncertain",
  [waitingStatus]: "waits for approval",
};

const joined = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ") || null;
const runTime = (run: RunSummary) => run.finishedAt ?? run.startedAt ?? run.createdAt;

/** A run's line: its number, what it does, and what it says. */
function runReason(run: RunSummary | null, status: string, statusDetail: string | null): string | null {
  if (!run) return statusDetail;
  return joined(`Run #${run.number} ${runVerbs[status] ?? status}`, run.detail ?? statusDetail);
}

const fine: HealthState = { health: "fine", cause: null, reason: null, since: null, check: null, run: null };

/**
 * One state from what the checks answer and what the deploy status says: every check down, or a status in
 * `problemStatuses`, is a problem; some checks down is degraded; a run waiting for approval is waiting; the rest is fine.
 */
export function healthOf(checks: UptimeCheck[], deployed?: Deployed | null): HealthState {
  const liveness = livenessOf(checks);
  const down = checks.find((c) => c.status === "down") ?? null;
  if (liveness === "down" && down) {
    return { health: "problem", cause: causes.down, reason: joined(down.url, down.detail), since: down.since, check: down, run: null };
  }
  if (deployed && problemStatuses.includes(deployed.status)) {
    const run = [deployed.activeRun, deployed.lastRun].find((r) => r?.status === deployed.status) ?? null;
    return {
      health: "problem", cause: deployed.status, reason: runReason(run, deployed.status, deployed.statusDetail),
      since: run ? runTime(run) : null, check: null, run,
    };
  }
  if (liveness === "degraded" && down) {
    const answered = checks.filter((c) => c.status !== "pending").length;
    const count = checks.filter((c) => c.status === "down").length;
    return {
      health: "degraded", cause: causes.degraded, reason: `${count} of ${answered} checks down: ${joined(down.url, down.detail)}`,
      since: down.since, check: down, run: null,
    };
  }
  if (deployed?.status === waitingStatus) {
    const run = deployed.activeRun?.status === waitingStatus ? deployed.activeRun : null;
    return {
      health: "waiting", cause: waitingStatus, reason: runReason(run, waitingStatus, deployed.statusDetail),
      since: run?.createdAt ?? null, check: null, run,
    };
  }
  return fine;
}

/** An item's own state with the states of everything under it. */
export function rollUp(own: Health, below: Health[]): Rollup {
  const count = (health: Health) => below.filter((h) => h === health).length;
  return { health: below.reduce(worse, own), problem: count("problem"), degraded: count("degraded"), waiting: count("waiting") };
}

/** Items worst first; items in the same state keep their order. */
export function byHealth<T>(items: T[], health: (item: T) => Health): T[] {
  return items
    .map((item, i) => ({ item, i, rank: healthRank[health(item)] }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.item);
}

/** The tree with each column worst first: nodes and machines by what is under them too, services by their own state. */
export function sortTree(nodes: NodeEntry[]): NodeEntry[] {
  return byHealth(nodes, (n) => n.rolled.health).map((n) => ({
    ...n,
    machines: byHealth(n.machines, (m) => m.rolled.health).map((m) => ({ ...m, services: byHealth(m.services, (s) => s.state.health) })),
  }));
}

/** One item that needs a look, with the way to it. */
export interface AttentionItem {
  key: string;
  node: NodeEntry;
  machine: MachineEntry | null;
  service: ServiceEntry | null;
  state: HealthState;
}

/** Every node, machine and service whose own state is not fine, worst first, then in the tree's order. */
export function attentionOf(nodes: NodeEntry[]): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const node of nodes) {
    items.push({ key: node.key, node, machine: null, service: null, state: node.state });
    for (const machine of node.machines) {
      items.push({ key: machine.key, node, machine, service: null, state: machine.state });
      for (const service of machine.services) items.push({ key: service.key, node, machine, service, state: service.state });
    }
  }
  return byHealth(
    items.filter((i) => i.state.health !== "fine"),
    (i) => i.state.health,
  );
}

/** The lowest percentage of the checks over the window: the one a person would want to know about. Null without answers. */
export function percentOf(checks: UptimeCheck[], window: UptimeWindow): number | null {
  const values = checks.map((c) => c.uptime[window]).filter((v): v is number => v !== null && v !== undefined);
  return values.length === 0 ? null : Math.min(...values);
}

export function formatPercent(value: number | null): string {
  if (value === null) return "—";
  if (value === 100) return "100%";
  return `${value >= 99.95 || value === 0 ? value.toFixed(2) : value.toFixed(1)}%`;
}

/** Where Proxmox's web interface shows a guest, on the node's endpoint. */
export function proxmoxGuestUrl(endpoint: string, kind: string, vmid: number): string {
  return `${endpoint.replace(/\/?$/, "/")}#v1:0:=${kind}%2F${vmid}:4:::::::`;
}

/**
 * The tab Proxmox opens in for one node. Links name it, so opening Proxmox again goes to that tab, and browsers bring it
 * to the front, instead of opening another.
 */
export function proxmoxTab(node: NodeEntry): string {
  return `proxmox-${`${node.installation.address}-${node.host.name}`.replace(/[^A-Za-z0-9-]/g, "-")}`;
}

export function nodeEndpoint(node: NodeEntry): string | null {
  return node.host.endpoint ?? node.installation.endpoint;
}

export function guestKind(guest: GuestSummary): string {
  return guest.observed?.kind ?? (guest.type === "container" ? "lxc" : "qemu");
}

/** Nodes, their machines and services, with what the uptime checks say about each. */
export function buildTree(inventory: Inventory, uptime: Uptime | undefined): NodeEntry[] {
  const checks = uptime?.checks ?? [];
  const nodes: NodeEntry[] = [];
  for (const lab of inventory.labs) {
    for (const installation of lab.installations) {
      // An installation whose definition lists no host, and that nothing observed yet, still shows, under its own name.
      const hosts: ObservedHost[] =
        installation.hosts.length > 0
          ? installation.hosts
          : [{ name: installation.name, declared: false, online: null, cpu: null, maxCpu: null, memoryBytes: null, maxMemoryBytes: null,
              uptimeSeconds: null, concurrentOperations: null, endpoint: installation.endpoint }];
      for (const host of hosts) {
        const own = checks.filter(
          (c) => c.kind === "proxmox-api" && c.installation === installation.address && (c.host === host.name || c.host === null),
        );
        // A guest whose definition names no known host stays with the first one, so it is never lost.
        const machines = installation.guests
          .filter((g) => g.lifecycle !== "retired")
          .filter((g) => g.host === host.name || (host === hosts[0] && !hosts.some((h) => h.name === g.host)))
          .map((guest): MachineEntry => {
            const services = guest.services.map((service): ServiceEntry => {
              const serviceChecks = checks.filter((c) => isServiceCheck(c) && c.resource === service.address);
              return {
                key: service.address, service, checks: serviceChecks, liveness: livenessOf(serviceChecks), state: healthOf(serviceChecks, service),
              };
            });
            const guestChecks = checks.filter((c) => isMachineCheck(c) && c.resource === guest.address);
            const state = healthOf(guestChecks, guest);
            const rolled = rollUp(state.health, services.map((s) => s.state.health));
            return { key: guest.address, guest, checks: guestChecks, liveness: livenessOf(guestChecks), state, rolled, services };
          });
        const unmanaged = installation.unmanagedGuests
          .filter((g) => g.host === host.name || (host === hosts[0] && !hosts.some((h) => h.name === g.host)))
          .map((guest) => ({ key: `unmanaged:${installation.address}:${guest.vmid}`, guest }));
        const state = healthOf(own);
        const below = machines.flatMap((m) => [m.state.health, ...m.services.map((s) => s.state.health)]);
        nodes.push({
          key: `${installation.address}/${host.name}`,
          installation,
          host,
          checks: own,
          liveness: livenessOf(own),
          state,
          rolled: rollUp(state.health, below),
          machines,
          unmanaged,
        });
      }
    }
  }
  return nodes;
}

/** What the installation is waiting for, in a word or two, for a node's row; null when nothing. */
export function installationNote(installation: InstallationSummary): string | null {
  if (!installation.valid) return "Invalid";
  if (installation.valid && installation.trust.untrusted.length > 0) return "Needs trust";
  if (installation.issueCount > 0) return plural(installation.issueCount, "error");
  if (!installation.managed) return "Observed only";
  return null;
}

/** Whether something is wrong: a problem or degraded. Waiting for the operator is not a problem. */
export const isProblem = (health: Health) => health === "problem" || health === "degraded";

export interface Filters {
  /** Lower-case words that must all appear. */
  text: string;
  problems: boolean;
  /** Guest statuses to keep, with the nodes above them; empty keeps every guest. */
  statuses?: string[];
}

const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);

function matches(haystack: (string | number | null | undefined)[], text: string): boolean {
  const all = haystack.filter((h) => h !== null && h !== undefined).join(" ").toLowerCase();
  return words(text).every((w) => all.includes(w));
}

export const nodeText = (n: NodeEntry) => [n.host.name, n.installation.name, n.installation.address, nodeEndpoint(n)];
export const machineText = (m: MachineEntry) => [m.guest.name, m.guest.address, m.guest.accessAddress, m.guest.vmid, m.guest.workflow?.reference];
/** A service's check, of an http(s) link or a tcp:// one. */
export const isServiceCheck = (c: UptimeCheck) => c.kind === "service-http" || c.kind === "service-tcp";
export const isMachineCheck = (c: UptimeCheck) => c.kind === "guest-ssh" || c.kind === "guest-http";

/** A link people can open in a browser: a tcp:// link is only checked. */
export const opensInBrowser = (link: string) => link.startsWith("http://") || link.startsWith("https://");

export const serviceText = (s: ServiceEntry) => [s.service.name, s.service.address, ...s.service.links];
export const unmanagedText = (u: UnmanagedEntry) => [u.guest.name, u.guest.vmid, u.guest.status, ...u.guest.tags];

/**
 * The tree as the filters leave it. Something stays when it matches or something below it does; what matches keeps
 * everything below it, so a node found by name still shows its machines. Problems keep only what is wrong by its own
 * state (see `isProblem`), and the nodes and machines above it. Statuses keep only the machines in one of them, and their nodes.
 */
export function filterTree(nodes: NodeEntry[], filters: Filters): NodeEntry[] {
  const text = filters.text.trim();
  const statuses = filters.statuses ?? [];
  if (!text && !filters.problems && statuses.length === 0) return nodes;
  const result: NodeEntry[] = [];
  for (const node of nodes) {
    const nodeHit = !text || matches(nodeText(node), text);
    const machines: MachineEntry[] = [];
    for (const machine of node.machines) {
      if (statuses.length > 0 && !statuses.includes(machine.guest.status)) continue;
      const machineHit = nodeHit || matches(machineText(machine), text);
      const found = machine.services.filter((s) => machineHit || matches(serviceText(s), text));
      if (!machineHit && found.length === 0) continue;
      const services = filters.problems ? found.filter((s) => isProblem(s.state.health)) : found;
      if (filters.problems && !isProblem(machine.state.health) && services.length === 0) continue;
      machines.push({ ...machine, services });
    }
    const unmanaged = filters.problems || statuses.length > 0 ? [] : node.unmanaged.filter((u) => nodeHit || matches(unmanagedText(u), text));
    const keepNode =
      statuses.length > 0
        ? machines.length > 0
        : filters.problems
          ? isProblem(node.state.health) || machines.length > 0
          : nodeHit || machines.length > 0 || unmanaged.length > 0;
    if (keepNode) result.push({ ...node, machines, unmanaged });
  }
  return result;
}

/** How many of each, for the summary: problems are what is wrong, waiting what waits for the operator. */
export function counts(nodes: NodeEntry[]) {
  const machines = nodes.flatMap((n) => n.machines);
  const services = machines.flatMap((m) => m.services);
  const all = [...nodes, ...machines, ...services];
  const problems = all.filter((x) => isProblem(x.state.health)).length;
  const waiting = all.filter((x) => x.state.health === "waiting").length;
  return { nodes: nodes.length, machines: machines.length, services: services.length, problems, waiting };
}

/** The mean of the checks' daily percentages, oldest day first; null for a day nothing answered. */
export function dailyMean(checks: UptimeCheck[], days = 30): (number | null)[] {
  return Array.from({ length: days }, (_, i) => {
    const values = checks.map((c) => c.daily[30 - days + i]).filter((v): v is number => v !== null && v !== undefined);
    return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
  });
}

/** A strip bar's state for a percentage: u up, d down, p partly, - no answers. */
export function barState(value: number | null): "u" | "d" | "p" | "-" {
  return value === null ? "-" : value === 100 ? "u" : value === 0 ? "d" : "p";
}
