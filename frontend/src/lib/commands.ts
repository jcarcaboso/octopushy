import type { GuestSummary, ObservedHost, Repository, RunSummary, ServiceSummary } from "../api/types";
import { statusStyle } from "../components/status";
import type { RunDecisionKind } from "./runDecisions";
import { machineCanRun } from "./downNow";
import { machineNoun } from "./format";
import type { NodeEntry } from "./inventory";
import { paths } from "./paths";
import { runProgress, runTarget, runTitle } from "./runs";
import { themeNames, themes, type Theme, type View } from "./viewPrefs";
import { canWake } from "./wake";
import { nodeId } from "./capacity";

/** What choosing a command does. Each opens the same confirmation its page would, or goes somewhere. */
export type CommandAct =
  | { kind: "go"; to: string }
  | { kind: "sync" }
  | { kind: "decide"; decision: RunDecisionKind; run: RunSummary }
  | { kind: "deploy"; service: ServiceSummary }
  | { kind: "action"; guest: GuestSummary; action: string; description: string | null; destructive: boolean }
  | { kind: "wake"; installationId: string; host: ObservedHost }
  | { kind: "theme"; theme: Theme }
  | { kind: "view"; view: View };

/** What a command's tile shows: a kind's hue and icon, a service's own icon, a machine's VM or container, or a verb's icon. */
export type CommandTile =
  | { kind: "service"; service: ServiceSummary }
  | { kind: "machine"; guest: GuestSummary }
  | { kind: "node" | "run" | "page" }
  | { kind: "verb"; verb: "sync" | "approve" | "reject" | "cancel" | "stop" | "deploy" | "action" | "wake" | "theme" | "view" };

export interface Command {
  id: string;
  label: string;
  hint: string;
  tile: CommandTile;
  act: CommandAct;
  /** Lower-case words it is found by, its label and hint among them. */
  text: string;
}

/** A machine's workflow action, as its detail lists it. */
export interface MachineAction {
  id: string;
  description: string | null;
  /** The workflow declares it destructive, so its confirmation warns. */
  destructive: boolean;
}

export interface CommandInput {
  nodes: NodeEntry[];
  waiting: RunSummary[];
  running: RunSummary[];
  /** Other recent runs, to jump to. */
  recent?: RunSummary[];
  /** Whether each running run may be force stopped (its detail's canForceStop), by run id. */
  forceStoppable?: Record<string, boolean>;
  /** Each machine's workflow actions, by machine id, for machines whose detail has been read. */
  machineActions?: Record<string, MachineAction[]>;
  repository?: Repository;
  view: View;
  theme: Theme;
}

export { machineCanRun };

/**
 * A machine can take one of its workflow's actions (a setup run) now. That run reaches the machine over SSH and needs no
 * Proxmox API, so unlike a deploy it does not wait for an observation: only what is known to stop it holds it back. A
 * setup the server refuses (`refused`), a machine not active or not valid, a run already on it, its host known to be
 * offline, or Proxmox saying it is not running. The machine's panel, its page and the command bar all ask this.
 */
export function machineCanTakeAction(guest: GuestSummary, node: NodeEntry | null, refused: string | null | undefined): boolean {
  return !refused && guest.lifecycle === "active" && guest.valid && !guest.activeRun && node?.host.online !== false &&
    (!guest.observed || guest.observed.status === "running");
}

const systemPages: [string, string][] = [
  ["Repository", paths.repository],
  ["Editor", paths.editor],
  ["Agents", paths.agents],
  ["History", paths.events],
  ["Tokens", paths.tokens],
  ["Backup", paths.backup],
  ["Appearance", paths.appearance],
];

const places: [string, string][] = [
  ["Home", paths.home],
  ["Services", paths.services],
  ["Machines", paths.machines],
  ["Nodes", paths.nodes],
  ["Runs", paths.runs],
  ["Vault", paths.vault],
];

/** Every command that can run right now, things first, so a bare name lands on the thing. */
export function commands(input: CommandInput): Command[] {
  const out: Command[] = [];
  const add = (id: string, label: string, hint: string, tile: CommandTile, act: CommandAct, keys = "") =>
    out.push({ id, label, hint, tile, act, text: `${label} ${hint} ${keys}`.toLowerCase() });
  const runName = (run: RunSummary) => `${runTitle(run)} ${runTarget(run).name}`;

  // Things.
  for (const node of input.nodes) {
    for (const machine of node.machines) {
      for (const s of machine.services) {
        add(`service:${s.service.id}`, s.service.name, `Service on ${machine.guest.name}`, { kind: "service", service: s.service }, { kind: "go", to: paths.servicePeek(s.service.id) }, s.service.links.join(" "));
      }
    }
  }
  for (const node of input.nodes) {
    for (const machine of node.machines) {
      const noun = machineNoun(machine.guest.type, machine.guest.observed?.kind) === "VM" ? "VM" : "Container";
      add(`machine:${machine.guest.id}`, machine.guest.name, `${noun} on ${node.host.name}`, { kind: "machine", guest: machine.guest }, { kind: "go", to: paths.machinePeek(machine.guest.id) }, `machine ${noun} ${machine.guest.accessAddress ?? ""}`);
    }
  }
  for (const node of input.nodes) add(`node:${node.key}`, node.host.name, "Node", { kind: "node" }, { kind: "go", to: paths.nodePeek(nodeId(node)) });
  const seen = new Set<string>();
  for (const run of [...input.waiting, ...input.running, ...(input.recent ?? [])]) {
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    add(`run:${run.id}`, `#${run.number} ${runName(run)}`, statusStyle(run.status).word, { kind: "run" }, { kind: "go", to: paths.run(run.id) }, "run");
  }
  for (const [label, to] of places) add(`page:${to}`, label, "Page", { kind: "page" }, { kind: "go", to });
  for (const [label, to] of systemPages) add(`page:${to}`, label, "System", { kind: "page" }, { kind: "go", to }, "system settings");

  // Verbs: only what can run now.
  const repo = input.repository;
  if (repo?.url && !repo.sync) {
    add("sync", "Sync the repository", [repo.branch, repo.revision?.commit.slice(0, 7)].filter(Boolean).join(" · "), { kind: "verb", verb: "sync" }, { kind: "sync" }, "fetch pull");
  }
  for (const run of input.waiting) {
    const step = runProgress(run).approval;
    if (!step) continue;
    if (step.planSha256) add(`approve:${run.id}`, `Approve #${run.number}`, runName(run), { kind: "verb", verb: "approve" }, { kind: "decide", decision: "approve", run }, `${run.number}`);
    add(`reject:${run.id}`, `Reject #${run.number}`, runName(run), { kind: "verb", verb: "reject" }, { kind: "decide", decision: "reject", run }, `${run.number}`);
  }
  for (const run of input.running) {
    if (run.canCancel) add(`cancel:${run.id}`, `Cancel #${run.number}`, runName(run), { kind: "verb", verb: "cancel" }, { kind: "decide", decision: "cancel", run }, `${run.number}`);
    if (input.forceStoppable?.[run.id]) add(`stop:${run.id}`, `Force stop #${run.number}`, runName(run), { kind: "verb", verb: "stop" }, { kind: "decide", decision: "stop", run }, `${run.number}`);
  }
  for (const node of input.nodes) {
    if (canWake(node.host, node.installation.observeError !== null)) {
      add(`wake:${node.key}`, `Wake ${node.host.name}`, "Node", { kind: "verb", verb: "wake" }, { kind: "wake", installationId: node.installation.id, host: node.host });
    }
  }
  for (const node of input.nodes) {
    for (const machine of node.machines) {
      if (machineCanRun(machine, node)) {
        for (const s of machine.services) {
          if (s.service.valid && !s.service.activeRun) add(`deploy:${s.service.id}`, `Deploy ${s.service.name}`, machine.guest.name, { kind: "verb", verb: "deploy" }, { kind: "deploy", service: s.service });
        }
      }
      // The detail's actions are given only where its setup is not refused.
      if (!machineCanTakeAction(machine.guest, node, null)) continue;
      for (const action of input.machineActions?.[machine.guest.id] ?? []) {
        add(`action:${machine.guest.id}:${action.id}`, `${action.id} ${machine.guest.name}`, "Machine action", { kind: "verb", verb: "action" }, { kind: "action", guest: machine.guest, action: action.id, description: action.description, destructive: action.destructive }, "run");
      }
    }
  }
  const other: View = input.view === "advanced" ? "simple" : "advanced";
  add("view", other === "advanced" ? "Switch to Advanced" : "Switch to Simple", "Shift A", { kind: "verb", verb: "view" }, { kind: "view", view: other }, "view detail simple advanced");
  for (const theme of themes) {
    add(`theme:${theme}`, `Theme ${themeNames[theme]}`, theme === input.theme ? "In use" : "Appearance", { kind: "verb", verb: "theme" }, { kind: "theme", theme }, `appearance colours colors ${theme}`);
  }
  return out;
}

/** What an empty bar offers: the verbs that are likely wanted now. */
const firstOffered = ["approve:", "sync", "wake:", "view"];

/**
 * The commands that match every word typed, best first: a label that starts with a word, then a word that starts at a
 * word boundary, then one inside a word, then one only in the hint. At most `limit`.
 */
export function searchCommands(all: Command[], query: string, limit = 8): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return all.filter((c) => firstOffered.some((f) => c.id.startsWith(f))).slice(0, limit);
  return all
    .map((command, order) => {
      const label = command.label.toLowerCase();
      let score = 0;
      for (const word of words) {
        if (!command.text.includes(word)) return null;
        const at = label.indexOf(word);
        score += at < 0 ? 60 : at === 0 ? 0 : /[\s#\-@/.]/.test(label[at - 1]) ? 4 + at / 10 : 12 + at / 10;
      }
      return { command, score: score + label.length / 100, order };
    })
    .filter((x): x is { command: Command; score: number; order: number } => x !== null)
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .slice(0, limit)
    .map((x) => x.command);
}
