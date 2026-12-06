import type { GuestSummary, ObservedGuest, RunSummary, UptimeCheck } from "../../api/types";
import { machineCanRun } from "../../lib/commands";
import { nodeOffline } from "../../lib/downNow";
import { machineNoun } from "../../lib/format";
import { percentOf, problemStatuses, waitingStatus, type MachineEntry, type NodeEntry } from "../../lib/inventory";
import { runTitle } from "../../lib/runs";
import { hostOf, runCause, serviceRows, stateRank, type ServiceRow } from "../services/rows";

/** One row of the Machines list: a managed machine with its node, state, cause and services, or one Proxmox lists that no definition manages. */
export interface MachineRow {
  /** The guest's id; for an unmanaged machine `unmanaged:<installation>:<vmid>`. */
  id: string;
  name: string;
  node: NodeEntry;
  /** The managed machine; null for an unmanaged one. */
  entry: MachineEntry | null;
  guest: GuestSummary | null;
  /** What Proxmox reports of it; null until observed. */
  observed: ObservedGuest | null;
  /** "VM" or "container". */
  noun: "VM" | "container";
  vmid: number | null;
  /** A status for StateMark. */
  state: string;
  /** Another word than the status's own, such as "Partly down". */
  stateLabel?: string;
  /** Not fine and not busy: what the Needs attention filter keeps. */
  attention: boolean;
  /** Why it is not fine, in words; null when it is fine. */
  cause: string | null;
  /** The run behind the state, when a run decided it. */
  run: RunSummary | null;
  /** The check that is down, when one decided it. */
  check: UptimeCheck | null;
  /** Its services as the Services list has them, worst first. */
  services: ServiceRow[];
  /** The worst of its services that needs attention; null when none does. */
  worst: ServiceRow | null;
  cores: number | null;
  memoryBytes: number | null;
  /** The lowest 30-day uptime of its own checks (SSH or HTTP). */
  month: number | null;
  /** Whether a workflow action can start on it now (see `machineCanRun`). */
  canRun: boolean;
}

const busy = ["running", "assigned", "queued"];

type MachineState = Pick<MachineRow, "state" | "stateLabel" | "attention" | "cause" | "run" | "check">;

/** The machine's state and cause, from its node, its runs, its deploy status, what Proxmox reports and its checks, in that order. */
export function machineState(guest: GuestSummary, entry: MachineEntry, node: NodeEntry): MachineState {
  const none = { run: null, check: null };
  const runOf = (status: string) => [guest.activeRun, guest.lastRun].find((r) => r?.status === status) ?? null;
  if (nodeOffline(node)) return { state: "node-offline", attention: true, cause: `${node.host.name} is offline`, ...none };
  if (busy.includes(guest.status) || (guest.activeRun && busy.includes(guest.activeRun.status))) {
    const run = guest.activeRun;
    return { state: "running", attention: false, cause: run ? `${runTitle(run)} #${run.number} is running` : guest.statusDetail, run, check: null };
  }
  if (guest.status === waitingStatus) {
    const run = runOf(waitingStatus);
    return { state: waitingStatus, attention: true, cause: runCause(run, waitingStatus, guest.statusDetail), run, check: null };
  }
  if (problemStatuses.includes(guest.status)) {
    const run = runOf(guest.status);
    const cause = guest.status === "missing" ? (guest.statusDetail ?? "Its folder was deleted") : runCause(run, guest.status, guest.statusDetail);
    return { state: guest.status, attention: true, cause, run, check: null };
  }
  if (guest.drift?.kind === "missing") return { state: "gone", attention: true, cause: guest.drift.detail, ...none };
  if (guest.drift?.kind === "moved") {
    return { state: "moved", attention: true, cause: guest.drift.observedHost ? `On ${guest.drift.observedHost}: ${guest.drift.detail}` : guest.drift.detail, ...none };
  }
  const answered = entry.checks.filter((c) => c.status !== "pending");
  const down = answered.filter((c) => c.status === "down");
  if (down.length > 0) {
    const first = down[0];
    const said = `${hostOf(first.url)} does not answer${first.detail ? `: ${first.detail}` : ""}`;
    if (down.length === answered.length) return { state: "down", attention: true, cause: said, run: null, check: first };
    return { state: "down", stateLabel: "Partly down", attention: true, cause: `${down.length} of ${answered.length} checks down. ${said}`, run: null, check: first };
  }
  if (guest.observed?.status === "stopped") return { state: "stopped", attention: false, cause: null, ...none };
  return { state: guest.status, attention: false, cause: guest.status === "in-sync" ? null : guest.statusDetail, ...none };
}

/**
 * A managed machine's state as a mark, the way the Machines list says it: one answer for Home's map, Nodes and a node's
 * panel. `shown` is false when it is fine and idle, where a card or a chip adds no mark.
 */
export function machineMark(entry: MachineEntry, node: NodeEntry): { status: string; label?: string; attention: boolean; shown: boolean } {
  const s = machineState(entry.guest, entry, node);
  return { status: s.state, label: s.stateLabel, attention: s.attention, shown: s.attention || ["running", "stopped"].includes(s.state) };
}

/** Every managed machine that is not retired or detached, then every machine Proxmox lists that no definition manages. */
export function machineRows(nodes: NodeEntry[]): MachineRow[] {
  const byMachine = new Map<string, ServiceRow[]>();
  for (const s of serviceRows(nodes)) byMachine.set(s.machine.id, [...(byMachine.get(s.machine.id) ?? []), s]);
  const rows: MachineRow[] = [];
  for (const node of nodes) {
    for (const entry of node.machines) {
      const { guest } = entry;
      if (guest.status === "retired" || guest.status === "detached") continue;
      const services = (byMachine.get(guest.id) ?? []).sort((a, b) => stateRank(a.state) - stateRank(b.state));
      rows.push({
        id: guest.id,
        name: guest.name,
        node,
        entry,
        guest,
        observed: guest.observed,
        noun: machineNoun(guest.type, guest.observed?.kind),
        vmid: guest.vmid ?? guest.observed?.vmid ?? null,
        ...machineState(guest, entry, node),
        services,
        worst: services.find((s) => s.attention) ?? null,
        cores: guest.observed?.maxCpu ?? null,
        memoryBytes: guest.observed?.maxMemoryBytes ?? null,
        month: percentOf(entry.checks, "month"),
        canRun: machineCanRun(entry, node),
      });
    }
  }
  for (const node of nodes) {
    for (const u of node.unmanaged) {
      const g = u.guest;
      rows.push({
        id: u.key,
        name: g.name ?? `VMID ${g.vmid}`,
        node,
        entry: null,
        guest: null,
        observed: g,
        noun: machineNoun(null, g.kind),
        vmid: g.vmid,
        state: g.status === "stopped" ? "stopped" : "unmanaged",
        attention: false,
        cause: null,
        run: null,
        check: null,
        services: [],
        worst: null,
        cores: g.maxCpu,
        memoryBytes: g.maxMemoryBytes,
        month: null,
        canRun: false,
      });
    }
  }
  return rows;
}

/** Worst first, and the machines Octopushy does not manage after every managed one. */
export const machineRank = (row: MachineRow) => (row.guest ? stateRank(row.state) : 9);

/** "4 GiB", "1.5 GiB", "512 MiB". */
function memoryText(bytes: number): string {
  const gib = bytes / 1024 ** 3;
  if (gib >= 1) return `${Number.isInteger(gib) ? gib : gib.toFixed(1)} GiB`;
  return `${Math.round(bytes / 1024 ** 2)} MiB`;
}

/** Cores and memory as Proxmox reports them, "2 cores · 4 GiB"; null when it reports neither. */
export function sizeText(cores: number | null | undefined, memoryBytes: number | null | undefined): string | null {
  const parts = [
    cores ? `${cores} ${cores === 1 ? "core" : "cores"}` : null,
    memoryBytes ? memoryText(memoryBytes) : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** "VM 112", "Container 121". */
export const kindText = (row: Pick<MachineRow, "noun" | "vmid">) => `${row.noun === "VM" ? "VM" : "Container"}${row.vmid !== null ? ` ${row.vmid}` : ""}`;
