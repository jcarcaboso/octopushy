import { describe, expect, it } from "vitest";
import type { GuestSummary, InstallationSummary, Inventory, Repository, RunSummary, ServiceSummary } from "../api/types";
import { commands, machineCanTakeAction, searchCommands, type CommandInput } from "./commands";
import { buildTree } from "./inventory";

const at = "2026-12-06T08:00:00Z";

const service = (name: string, extra: Partial<ServiceSummary> = {}): ServiceSummary => ({
  id: `svc-${name}`, address: `home/x/${name}`, name, status: "in-sync", statusDetail: null, valid: true, activeRun: null, lastRun: null,
  workflow: null, group: null, links: [], names: [], icon: null, ...extra,
});

const observed = (name: string, status: string) => ({
  vmid: 1, name, host: null, status, template: false, tags: [], maxCpu: 1, maxMemoryBytes: null, uptimeSeconds: null, managedBy: null, managedById: null, kind: "lxc",
});

const machine = (name: string, node: string, services: ServiceSummary[], extra: Partial<GuestSummary> = {}): GuestSummary => ({
  id: `guest-${name}`, address: `home/${node}/${name}`, name, host: node, vmid: 1, lifecycle: "active", status: "in-sync", statusDetail: null,
  valid: true, observed: observed(name, "running"), activeRun: null, lastRun: null, workflow: null, type: "container", accessAddress: null,
  services, links: [], ...extra,
});

const installation = (name: string, guests: GuestSummary[], online = true): InstallationSummary => ({
  id: name, address: `home/${name}`, name, type: "standalone", endpoint: null, valid: true, managed: true, issueCount: 0, observedAt: null,
  observeError: online ? null : "no route to host", observeErrorAt: null, observeBlockReason: null, observing: false, observeWaiting: null,
  proxmoxVersion: null, unmanagedCount: 0, unmanagedGuests: [], guests,
  hosts: [{ name, declared: true, online, cpu: null, maxCpu: null, memoryBytes: null, maxMemoryBytes: null, uptimeSeconds: null, concurrentOperations: null, endpoint: null, wakeOnLanMac: "aa:bb:cc:dd:ee:ff" }],
  trust: { endpoints: [], untrusted: [], trustedAt: null, trustedBy: null, managementChanged: false },
});

const busy: RunSummary = {
  id: "run-busy", number: 9, operation: "configure", resourceId: "guest-busy", resourceKind: "guest", address: "home/pve01/busy", status: "running",
  detail: null, reason: "manual", commit: null, createdAt: at, startedAt: at, finishedAt: null, currentStep: "apply", waiting: null, steps: [], canCancel: false,
};

const waitingRun = (number: number, sha: string | null): RunSummary => ({
  ...busy, id: `run-${number}`, number, status: "awaiting-approval", resourceKind: "service", address: `home/pve01/apps/svc${number}`, operation: "pipeline",
  steps: [{ id: `step-${number}`, name: "approval", kind: "approval", status: "awaiting-approval", counts: null, planSha256: sha }],
});

function input(extra: Partial<CommandInput> = {}): CommandInput {
  const pve01 = installation("pve01", [
    machine("apps", "pve01", [service("fleet"), service("plane", { activeRun: busy }), service("broken", { valid: false })]),
    machine("cold", "pve01", [service("wiki")], { observed: observed("cold", "stopped") }),
    machine("busy", "pve01", [service("grafana")], { activeRun: busy }),
  ]);
  const korriban = installation("korriban", [machine("nas", "korriban", [service("samba")])], false);
  const inventory: Inventory = { revision: null, labs: [{ id: "lab", address: "home", name: "Home", valid: true, issues: [], installations: [pve01, korriban] }] };
  const repository: Repository = {
    url: "https://git.example.org/lab.git", branch: "main", pollSeconds: 60, credentialKind: "none", credentialUsername: null, credentialSet: false,
    lastFetchAt: at, lastFetchError: null, headCommit: null, revision: null,
  };
  return {
    nodes: buildTree(inventory, undefined),
    waiting: [waitingRun(218, "abc"), waitingRun(219, null)],
    running: [{ ...busy, canCancel: true }, { ...busy, id: "run-apply", number: 10 }],
    forceStoppable: { "run-apply": true },
    machineActions: { "guest-apps": [{ id: "update-tools", description: null, destructive: false }, { id: "wipe-cache", description: null, destructive: true }], "guest-nas": [{ id: "update-tools", description: null, destructive: false }], "guest-cold": [{ id: "update-tools", description: null, destructive: false }] },
    repository,
    view: "simple",
    theme: "graphite",
    ...extra,
  };
}

const labels = (list: { label: string }[]) => list.map((c) => c.label);

describe("the command bar's commands", () => {
  it("offers only what can run now: nothing on an offline node, a stopped or busy machine, or a service already running", () => {
    const all = labels(commands(input()));
    expect(all).toContain("Deploy fleet");
    expect(all).not.toContain("Deploy plane"); // its own run is going
    expect(all).not.toContain("Deploy broken"); // its definition is not valid
    expect(all).not.toContain("Deploy wiki"); // its machine is stopped
    expect(all).not.toContain("Deploy grafana"); // its machine is busy
    expect(all).not.toContain("Deploy samba"); // its node is offline
    expect(all).toContain("update-tools apps");
    expect(all).not.toContain("update-tools nas");
    expect(all).not.toContain("update-tools cold");
    // Things can still be jumped to.
    expect(all).toEqual(expect.arrayContaining(["samba", "nas", "korriban", "wiki"]));
  });

  it("offers a machine's actions without an observation, as its panel does, since they reach it over SSH; never a deploy", () => {
    const base = input();
    const pve01 = base.nodes.find((n) => n.installation.name === "pve01")!;
    const apps = pve01.machines.find((m) => m.guest.name === "apps")!;
    const unobserved = { ...apps, guest: { ...apps.guest, observed: null } };
    const nodes = base.nodes.map((n) => (n === pve01 ? { ...n, machines: n.machines.map((m) => (m === apps ? unobserved : m)) } : n));
    const all = labels(commands({ ...base, nodes }));
    expect(all).toContain("update-tools apps");
    expect(all).not.toContain("Deploy fleet");
    expect(machineCanTakeAction(unobserved.guest, null, null)).toBe(true);
    expect(machineCanTakeAction(unobserved.guest, pve01, "Setup is refused: the host key is not set.")).toBe(false);
  });

  it("carries whether a machine action is destructive to its confirmation", () => {
    const acts = commands(input()).filter((c) => c.act.kind === "action").map((c) => c.act);
    expect(acts).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "wipe-cache", destructive: true }),
      expect.objectContaining({ action: "update-tools", destructive: false }),
    ]));
  });

  it("offers Approve only with the fingerprint, Reject for every waiting run, Cancel and Force stop only where the API allows them", () => {
    const all = labels(commands(input()));
    expect(all).toEqual(expect.arrayContaining(["Approve #218", "Reject #218", "Reject #219", "Cancel #9", "Force stop #10"]));
    expect(all).not.toContain("Approve #219");
    expect(all).not.toContain("Cancel #10");
    expect(all).not.toContain("Force stop #9");
  });

  it("wakes only a node that may need waking, syncs only when a repository is set and no sync runs", () => {
    expect(labels(commands(input()))).toEqual(expect.arrayContaining(["Wake korriban", "Sync the repository"]));
    expect(labels(commands(input()))).not.toContain("Wake pve01");
    expect(labels(commands(input({ repository: undefined })))).not.toContain("Sync the repository");
    const syncing = { ...input().repository!, sync: { phase: "fetch", startedAt: at, commit: null, subject: null, author: null } };
    expect(labels(commands(input({ repository: syncing })))).not.toContain("Sync the repository");
  });

  it("switches to the other view and offers every theme, the one in use marked", () => {
    const all = commands(input({ view: "advanced", theme: "plum" }));
    expect(labels(all)).toContain("Switch to Simple");
    expect(all.find((c) => c.label === "Theme Plum")?.hint).toBe("In use");
    expect(all.find((c) => c.label === "Theme Paper")?.act).toEqual({ kind: "theme", theme: "paper" });
  });

  it("jumps to a thing's list with its side panel open", () => {
    const all = commands(input());
    expect(all.find((c) => c.label === "fleet")?.act).toEqual({ kind: "go", to: "/services?peek=svc-fleet" });
    expect(all.find((c) => c.label === "apps")?.act).toEqual({ kind: "go", to: "/machines?peek=guest-apps" });
    expect(all.find((c) => c.label === "korriban")?.act).toEqual({ kind: "go", to: "/nodes?peek=korriban" });
  });
});

describe("searching the commands", () => {
  it("needs every word, puts the thing named before what only mentions it, and offers the likely verbs when empty", () => {
    const all = commands(input());
    expect(labels(searchCommands(all, "fleet"))).toEqual(["fleet", "Deploy fleet"]);
    expect(labels(searchCommands(all, "deploy fl"))).toEqual(["Deploy fleet"]);
    expect(searchCommands(all, "nothing like this")).toEqual([]);
    expect(labels(searchCommands(all, ""))).toEqual(["Sync the repository", "Approve #218", "Wake korriban", "Switch to Advanced"]);
    expect(searchCommands(all, "e", 3)).toHaveLength(3);
  });
});
