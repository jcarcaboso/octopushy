import type {
  GuestSummary, InstallationSummary, Inventory, ObservedGuest, ObservedHost, RunSummary, ServiceSummary, Uptime, UptimeCheck,
} from "../api/types";

/** What the checks of something say together. `none`: nothing checks it; `pending`: no answer yet. */
export type Liveness = "up" | "degraded" | "down" | "pending" | "none";

/** The span an uptime percentage covers. */
export type UptimeWindow = "day" | "week" | "month";

/** One state for an item from its checks and its deploy status, worst first: see `healthRank`. */
export type Health = "problem" | "degraded" | "waiting" | "fine";

export const healthRank: Record<Health, number> = { problem: 0, degraded: 1, waiting: 2, fine: 3 };

/** The worse of two states. */
export const worse = (a: Health, b: Health): Health => (healthRank[a] <= healthRank[b] ? a : b);

/** Deploy statuses that mean the item is not what its definition says, whatever its checks answer. */
export const problemStatuses: readonly string[] = ["failed", "blocked", "uncertain", "invalid", "missing"];
/** The deploy status that waits for the operator. */
export const waitingStatus = "awaiting-approval";
/** Run and deploy statuses of work under way. */
export const busyStatuses: readonly string[] = ["running", "assigned", "queued"];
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
 * One state from what the checks answer and what the deploy status says: a status in `problemStatuses`, or every check
 * down, is a problem; some checks down is degraded; a run waiting for approval is waiting; the rest is fine. The deploy
 * status comes first, as on the Services and Machines lists: a failed deploy whose link is down says Failed, with its run.
 */
export function healthOf(checks: UptimeCheck[], deployed?: Deployed | null): HealthState {
  const liveness = livenessOf(checks);
  const down = checks.find((c) => c.status === "down") ?? null;
  if (deployed && problemStatuses.includes(deployed.status)) {
    const run = [deployed.activeRun, deployed.lastRun].find((r) => r?.status === deployed.status) ?? null;
    return {
      health: "problem", cause: deployed.status, reason: runReason(run, deployed.status, deployed.statusDetail),
      since: run ? runTime(run) : null, check: null, run,
    };
  }
  if (liveness === "down" && down) {
    return { health: "problem", cause: causes.down, reason: joined(down.url, down.detail), since: down.since, check: down, run: null };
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

/** How a link opens another site: the tab it opens in, no referrer, and for an untrusted site no window.opener. */
export interface OutsideLink {
  target: string;
  referrerPolicy: "no-referrer";
  rel?: string;
}

/**
 * What a link into a node's Proxmox carries. The endpoint comes from the repository, which is hostile input, and the
 * page it opens could use `window.opener` to send this tab elsewhere; on plain HTTP, the usual LAN deployment, the
 * browser ignores this app's Cross-Origin-Opener-Policy, so nothing else stops it. So only an endpoint the operator
 * trusted (in the installation's endpoints and not among the untrusted ones) opens in the node's named tab, which a
 * second press goes back to; that needs the opener kept, since rel="noopener" or "noreferrer" makes the browser open a
 * new tab each time. Any other opens in a new tab with rel="noopener noreferrer".
 */
export function proxmoxLink(node: NodeEntry): OutsideLink {
  const endpoint = nodeEndpoint(node);
  const { endpoints, untrusted } = node.installation.trust;
  if (endpoint !== null && endpoints.includes(endpoint) && !untrusted.includes(endpoint)) {
    return { target: proxmoxTab(node), referrerPolicy: "no-referrer" };
  }
  return { target: "_blank", referrerPolicy: "no-referrer", rel: "noopener noreferrer" };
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

/** Whether something is wrong: a problem or degraded. Waiting for the operator is not a problem. */
export const isProblem = (health: Health) => health === "problem" || health === "degraded";

/** A service's check, of an http(s) link or a tcp:// one. */
export const isServiceCheck = (c: UptimeCheck) => c.kind === "service-http" || c.kind === "service-tcp";
export const isMachineCheck = (c: UptimeCheck) => c.kind === "guest-ssh" || c.kind === "guest-http";

/** A link people can open in a browser: a tcp:// link is only checked. */
export const opensInBrowser = (link: string) => link.startsWith("http://") || link.startsWith("https://");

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
