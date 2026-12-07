import { allocationOf, nodeId, type Allocation } from "../../lib/capacity";
import { nodeOffline, nodeStateOf } from "../../lib/downNow";
import type { MachineEntry, NodeEntry } from "../../lib/inventory";
import { canWake } from "../../lib/wake";
import { machineMark } from "../machines/rows";
import { stateRank } from "../services/rows";

/** One node as Nodes shows it: its state in a word, what its machines were given, the machines that are not fine. */
export interface NodeRow {
  id: string;
  node: NodeEntry;
  name: string;
  offline: boolean;
  /** A status from components/status.ts and, where it differs, the word to show. */
  status: string;
  label?: string;
  /** Something to look at: offline, invalid, waiting for trust, a failed observation. */
  attention: boolean;
  /** Since when it does not answer: its check's since; else when Proxmox last answered. */
  since: string | null;
  lastSeen: string | null;
  /** What is wrong, in a few words; null when fine. */
  cause: string | null;
  alloc: Allocation;
  /** Its machines that need attention, worst first, each with its state as the Machines list says it. */
  troubled: { entry: MachineEntry; status: string; label?: string }[];
  wakeable: boolean;
}

export function nodeRow(node: NodeEntry): NodeRow {
  const offline = nodeOffline(node);
  const { installation, host } = node;
  const check = node.checks.find((c) => c.status === "down") ?? null;
  const observeFailed = installation.observeError !== null;
  const { status, label, cause } = nodeStateOf(node);
  return {
    id: nodeId(node),
    node,
    name: host.name,
    offline,
    status,
    label,
    attention: status !== "up" && status !== "pending",
    since: check?.since ?? null,
    lastSeen: installation.observedAt,
    cause,
    alloc: allocationOf(node),
    troubled: offline
      ? []
      : node.machines
          .map((entry) => ({ entry, ...machineMark(entry, node) }))
          .filter((m) => m.attention)
          .sort((a, b) => stateRank(a.status) - stateRank(b.status)),
    wakeable: canWake(host, observeFailed),
  };
}

/** A machine's id from what Proxmox calls the VM: lowercase letters, digits and dashes. */
export function attachName(name: string | null): string {
  return (name ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
}
