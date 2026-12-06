import { nodeOffline } from "./downNow";
import { plural } from "./format";
import type { NodeEntry } from "./inventory";

/**
 * What a node has and what its machines were given: the size check on Nodes and the node choice in New machine.
 * Allocated totals are sums of the sizes Proxmox reports for the node's managed machines and the machines it does not
 * manage (templates left out). Memory decides whether a machine fits: it cannot be shared. Cores can be given out more
 * than once, so going over the node's cores is said, in words, and never rules a node out. An offline node never fits.
 */

export const GiB = 1024 ** 3;

export interface Allocation {
  cores: number;
  memoryBytes: number;
  /** Managed machines on the node, and the ones it does not manage, templates left out. */
  machines: number;
  unmanaged: number;
  /** Managed machines Proxmox reports no size for yet (not created, or not observed): not in the sums. */
  unsized: number;
}

export function allocationOf(node: NodeEntry): Allocation {
  let cores = 0;
  let memoryBytes = 0;
  let unsized = 0;
  for (const machine of node.machines) {
    const observed = machine.guest.observed;
    if (!observed || (observed.maxCpu === null && observed.maxMemoryBytes === null)) {
      unsized += 1;
      continue;
    }
    cores += observed.maxCpu ?? 0;
    memoryBytes += observed.maxMemoryBytes ?? 0;
  }
  const others = node.unmanaged.filter((u) => !u.guest.template);
  for (const other of others) {
    cores += other.guest.maxCpu ?? 0;
    memoryBytes += other.guest.maxMemoryBytes ?? 0;
  }
  return { cores, memoryBytes, machines: node.machines.length, unmanaged: others.length, unsized };
}

/** A size a new machine asks for: whole cores and GiB of memory. */
export interface Want {
  cores: number;
  memoryGiB: number;
}

/** `?fit=4,8` as a size; null unless both are whole numbers above zero. */
export function parseFit(value: string | null): Want | null {
  const match = /^(\d+),(\d+(?:\.\d+)?)$/.exec(value ?? "");
  if (!match) return null;
  const want = { cores: Number(match[1]), memoryGiB: Number(match[2]) };
  return want.cores > 0 && want.memoryGiB > 0 ? want : null;
}

export const formatFit = (want: Want) => `${want.cores},${want.memoryGiB}`;

/**
 * Why a node that answers cannot take a new machine, in a few words; null when it can. Observed only, a definition that
 * does not validate, an endpoint still to trust (plans wait for it), or a host installation.yaml does not declare.
 */
export function machineRefusal(node: NodeEntry): string | null {
  if (!node.installation.managed) return "Observed only";
  if (!node.installation.valid) return "Its definition does not validate";
  if (node.installation.trust.untrusted.length > 0) return "Needs trust: plans wait until you trust it";
  if (!node.host.declared) return "Not declared in installation.yaml";
  return null;
}

/** A node can take new machines: online, managed, valid, trusted and declared. */
export const takesMachines = (node: NodeEntry) => !nodeOffline(node) && machineRefusal(node) === null;

export interface Room {
  node: NodeEntry;
  /** Online, managed, valid, with its cores and memory known. */
  eligible: boolean;
  fits: boolean;
  /** Cores the machine would take past the node's total; 0 when within. */
  over: number;
  /** GiB missing when it does not fit. */
  short: number;
  /** Memory left after it, in bytes. */
  left: number;
}

export function roomOn(node: NodeEntry, want: Want): Room {
  const totalCores = node.host.maxCpu;
  const totalMemory = node.host.maxMemoryBytes;
  const eligible = takesMachines(node) && totalCores !== null && totalMemory !== null;
  if (!eligible) return { node, eligible, fits: false, over: 0, short: 0, left: 0 };
  const a = allocationOf(node);
  const freeMemory = totalMemory - a.memoryBytes;
  const wanted = want.memoryGiB * GiB;
  const fits = freeMemory >= wanted;
  return {
    node,
    eligible,
    fits,
    over: Math.max(0, a.cores + want.cores - totalCores),
    short: fits ? 0 : Math.ceil(((wanted - freeMemory) / GiB) * 10) / 10,
    left: freeMemory - wanted,
  };
}

/**
 * The nodes in the order a new machine should go: fits within its cores, fits with cores over, too small, cannot take
 * one. Within a group, fewest cores over, then the most memory left.
 */
export function fitOrder(nodes: readonly NodeEntry[], want: Want): Room[] {
  const group = (r: Room) => (!r.eligible ? 3 : !r.fits ? 2 : r.over > 0 ? 1 : 0);
  return nodes.map((node) => roomOn(node, want)).sort((a, b) => group(a) - group(b) || a.over - b.over || b.left - a.left);
}

export interface Verdict {
  /** A status from components/status.ts, for its icon and tone. */
  status: string;
  /** The answer, in a phrase: "Best fit", "Fits, 3 cores over", "6 GiB short", "Offline". */
  label: string;
  fits: boolean;
  best: boolean;
}

/** One phrase per node for a machine of this size. */
export function verdictOf(room: Room, best: boolean): Verdict {
  const { node } = room;
  if (nodeOffline(node)) return { status: "offline", label: "Offline", fits: false, best: false };
  if (!node.installation.managed) return { status: "unmanaged", label: "Observed only", fits: false, best: false };
  if (!node.installation.valid) return { status: "invalid", label: "Invalid", fits: false, best: false };
  // Managed and valid, and still refused: an endpoint to trust, or a host installation.yaml does not declare.
  const refusal = machineRefusal(node);
  if (refusal) return { status: node.installation.trust.untrusted.length > 0 ? "awaiting-approval" : "unmanaged", label: refusal, fits: false, best: false };
  if (!room.eligible) return { status: "unchecked", label: "Size not known", fits: false, best: false };
  if (!room.fits) return { status: "cancelled", label: `${room.short} GiB short`, fits: false, best: false };
  const fits = best ? "Best fit" : "Fits";
  if (room.over > 0) return { status: "slow", label: `${fits}, ${plural(room.over, "core")} over`, fits: true, best };
  return { status: "up", label: fits, fits: true, best };
}

/** Every node's verdict by its key. */
export function verdicts(nodes: readonly NodeEntry[], want: Want): Map<string, Verdict> {
  const order = fitOrder(nodes, want);
  const best = order[0]?.fits ? order[0].node.key : null;
  return new Map(order.map((room) => [room.node.key, verdictOf(room, room.node.key === best)]));
}

/** GiB as Deck writes them: one decimal under 100, none for whole numbers. */
export function gib(bytes: number): string {
  const value = bytes / GiB;
  const rounded = Math.round(value * 10) / 10;
  return value >= 100 || Number.isInteger(rounded) ? String(Math.round(value)) : rounded.toFixed(1);
}

/** Up for, short: "41 d", "5 h", "12 min". */
export function upFor(seconds: number | null): string | null {
  if (seconds === null || seconds <= 0) return null;
  if (seconds >= 86400) return `${Math.floor(seconds / 86400)} d`;
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)} h`;
  return `${Math.max(1, Math.floor(seconds / 60))} min`;
}

/**
 * A node's id in `?peek=` and in its page's path: its installation's id, which is what the rest of the app links to,
 * with the host's name after a `~` when the installation has several hosts.
 */
export function nodeId(node: NodeEntry): string {
  return node.installation.hosts.length > 1 ? `${node.installation.id}~${node.host.name}` : node.installation.id;
}

/** The node an id names: exactly, or the first host of an installation named by its id alone. */
export function findNode(nodes: readonly NodeEntry[], id: string): NodeEntry | undefined {
  return nodes.find((n) => nodeId(n) === id) ?? nodes.find((n) => n.installation.id === id);
}
