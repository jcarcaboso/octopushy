import { describe, expect, it } from "vitest";
import type { GuestSummary, InstallationSummary, Inventory, Repository, RunSummary, ServiceSummary, UptimeCheck } from "../api/types";
import { machineRows } from "../pages/machines/rows";
import { nodeRow } from "../pages/nodes/rows";
import { serviceRows } from "../pages/services/rows";
import { verdictOf, type Room } from "./capacity";
import { downNow, type DownRow } from "./downNow";
import { buildTree, waitingStatus, type NodeEntry } from "./inventory";

// Down now against the list pages: whatever Nodes, Machines or Services marks as needing attention has a row here, so
// the top bar and Home never say "All up" while a list shows a problem. Runs waiting for approval are the Waiting queue's.

const at = "2026-12-06T08:00:00Z";

const run = (number: number, status: string, detail: string | null = null): RunSummary => ({
  id: `run-${number}`, number, operation: "pipeline", resourceId: "r", resourceKind: "service", address: "home/x", status, detail, reason: "manual",
  commit: null, createdAt: at, startedAt: at, finishedAt: at, currentStep: null, waiting: null, steps: [], canCancel: false,
});

const service = (name: string, extra: Partial<ServiceSummary> = {}): ServiceSummary => ({
  id: `svc-${name}`, address: "", name, status: "in-sync", statusDetail: null, valid: true, activeRun: null, lastRun: null, workflow: null,
  group: null, links: [`https://${name}.test/`], names: [], icon: null, ...extra,
});

const machine = (name: string, node: string, services: ServiceSummary[] = [], extra: Partial<GuestSummary> = {}): GuestSummary => ({
  id: `guest-${name}`, address: `home/${node}/${name}`, name, host: node, vmid: 100, lifecycle: "active", status: "in-sync", statusDetail: null,
  valid: true, activeRun: null, lastRun: null, workflow: null, type: "vm", accessAddress: null, links: [],
  observed: { vmid: 100, name, host: node, status: "running", template: false, tags: [], maxCpu: 2, maxMemoryBytes: null, uptimeSeconds: null, managedBy: null, managedById: null, kind: "qemu" },
  services: services.map((s) => ({ ...s, address: `home/${node}/${name}/${s.name}` })),
  ...extra,
});

const installation = (name: string, guests: GuestSummary[] = [], extra: Partial<InstallationSummary> = {}): InstallationSummary => ({
  id: name, address: `home/${name}`, name, type: "standalone", endpoint: `https://${name}:8006/`, valid: true, managed: true, issueCount: 0,
  observedAt: at, observeError: null, observeErrorAt: null, observeBlockReason: null, observing: false, observeWaiting: null, proxmoxVersion: null,
  hosts: [{ name, declared: true, online: true, cpu: 0.1, maxCpu: 8, memoryBytes: 1, maxMemoryBytes: 64 * 1024 ** 3, uptimeSeconds: 1, concurrentOperations: null, endpoint: null }],
  guests, unmanagedCount: 0, unmanagedGuests: [],
  trust: { endpoints: [`https://${name}:8006/`], untrusted: [], trustedAt: at, trustedBy: "ops", managementChanged: false },
  ...extra,
});

const check = (resource: string, url: string, status: string, kind = "service-http", installationAddress = "home/pve01"): UptimeCheck => ({
  key: `${kind}|${resource}|${url}`, kind, installation: installationAddress, host: null, resource, url, status, detail: null, since: at, checkedAt: at,
  elapsedMs: null, agent: null, uptime: { day: null, week: null, month: null }, beats: "", latency: [], daily: [],
});

const lab = (installations: InstallationSummary[], checks: UptimeCheck[] = []): NodeEntry[] => {
  const inventory: Inventory = { revision: null, labs: [{ id: "lab", address: "home", name: "Home", valid: true, issues: [], installations }] };
  return buildTree(inventory, { checking: true, intervalSeconds: 60, generatedAt: at, checks });
};

const repository = (valid = true): Repository => ({
  url: "https://git.example.org/lab.git", branch: "main", pollSeconds: 60, credentialKind: "none", credentialUsername: null, credentialSet: false,
  lastFetchAt: at, lastFetchError: null, headCommit: "4eb842a0c0ffee", sync: null,
  revision: { id: "rev", commit: "4eb842a0c0ffee", subject: "web: 8 GiB", author: "ops", committedAt: at, loadedAt: at, valid, errorCount: valid ? 0 : 2, warningCount: 0, isCurrentSource: true },
});

/** Every name Down now mentions: its rows, what they carry and what is inside them. */
const mentioned = (rows: DownRow[]): Set<string> => new Set(rows.flatMap((r) => [r.name, ...r.carried, ...mentioned(r.children)]));

/**
 * What the list pages say needs attention, leaving the Waiting queue's runs out: each as the names that may stand for it
 * in Down now, its own first, then for a service its machine (an offline node's row folds the machines on it).
 */
function listsSay(nodes: NodeEntry[]): string[][] {
  const wrong = (attention: boolean, state: string) => attention && state !== waitingStatus;
  return [
    // A node waiting for trust is wrong, though its status is the waiting one.
    ...nodes.map(nodeRow).filter((r) => r.attention).map((r) => [r.name]),
    // An offline node's row carries its machines by name.
    ...machineRows(nodes).filter((r) => r.guest && wrong(r.attention, r.state)).map((r) => [r.name]),
    ...serviceRows(nodes).filter((r) => wrong(r.attention, r.state)).map((r) => [r.service.name, r.machine.name]),
  ];
}

describe("Down now and the lists", () => {
  const nodes = lab([
    installation("pve01", [
      // A failed deploy whose link is also down; a machine Proxmox no longer lists; one on another node; one stopped and down.
      machine("apps", "pve01", [service("fleet", { status: "failed", lastRun: run(215, "failed", "port 8412 is already allocated") })]),
      machine("ghost", "pve01", [], { drift: { kind: "missing", vmid: 120, declaredHost: "pve01", observedHost: null, observedAt: at, detail: "VMID 120 is not on pve01." } }),
      machine("roamer", "pve01", [], { drift: { kind: "moved", vmid: 121, declaredHost: "pve01", observedHost: "pve02", observedAt: at, detail: "VMID 121 is on pve02." } }),
      machine("cold", "pve01", [service("wiki")], { observed: { ...machine("x", "pve01").observed!, status: "stopped" } }),
      machine("draft", "pve01", [service("blog")], { valid: false }),
    ]),
    installation("bad-yaml", [], { valid: false }),
    installation("new-node", [], { trust: { endpoints: ["https://new-node:8006/"], untrusted: ["https://new-node:8006/"], trustedAt: null, trustedBy: null, managementChanged: false } }),
    installation("blind", [], { observeError: "401 Unauthorized: the token was revoked", observeErrorAt: at }),
    // Its host is online, its API check does not answer: the lists call it offline, and so does Down now.
    installation("api-down", [machine("dns", "api-down", [service("resolver")])]),
  ], [
    check("home/pve01/apps/fleet", "https://fleet.test/", "down"),
    check("home/pve01/cold/wiki", "https://wiki.test/", "down"),
    check("home/pve01/draft/blog", "https://blog.test/", "down"),
    check("home/api-down", "https://api-down:8006/", "down", "proxmox-api", "home/api-down"),
  ]);
  const rows = downNow({ nodes, repository: repository(false) });
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));

  it("has a row for everything a list marks as needing attention", () => {
    const said = listsSay(nodes);
    expect(said.length).toBeGreaterThan(8);
    const missing = said.filter((names) => !names.some((name) => mentioned(rows).has(name))).map((names) => names[0]);
    expect(missing).toEqual([]);
  });

  it("says the same word as the lists: Failed with the run for a failed deploy whose link is down (b)", () => {
    expect([by.fleet.status, by.fleet.action]).toEqual(["failed", { kind: "run", label: "Open run", runId: "run-215" }]);
    expect(serviceRows(nodes).find((r) => r.service.name === "fleet")!.state).toBe("failed");
  });

  it("calls a service on a node whose API does not answer Node offline on Services, and folds it into the node's row (a)", () => {
    expect(serviceRows(nodes).find((r) => r.service.name === "resolver")!.state).toBe("node-offline");
    expect(by["api-down"]).toMatchObject({ status: "offline" });
    expect(by["api-down"].carried).toContain("dns");
  });

  it("gives an invalid, an untrusted and an unobserved installation, a gone or moved machine and an invalid revision a row and the way to fix it (c)", () => {
    expect([by["bad-yaml"].status, by["bad-yaml"].action]).toEqual(["invalid", { kind: "link", label: "Issues", to: "/nodes/bad-yaml#issues" }]);
    expect([by["new-node"].status, by["new-node"].label, by["new-node"].action]).toEqual(["awaiting-approval", "Needs trust", { kind: "link", label: "Trust", to: "/nodes/new-node#trust" }]);
    expect([by.blind.label, by.blind.cause, by.blind.action]).toEqual(["Observation failed", "401 Unauthorized: the token was revoked", { kind: "link", label: "Open", to: "/nodes?peek=blind" }]);
    expect([by.ghost.status, by.ghost.cause, by.ghost.action]).toEqual(["gone", "VMID 120 is not on pve01.", { kind: "link", label: "Open", to: "/machines/guest-ghost" }]);
    expect([by.roamer.status, by.roamer.action]).toEqual(["moved", { kind: "link", label: "Accept placement", to: "/machines/guest-roamer/change?host=pve02" }]);
    const revision = rows.find((r) => r.key === "repo:revision")!;
    expect([revision.status, revision.cause, revision.action]).toEqual(["invalid", "4eb842a does not validate: web: 8 GiB", { kind: "link", label: "Issues", to: "/system" }]);
    // Each in the word its own list uses.
    for (const name of ["bad-yaml", "new-node", "blind"]) {
      const node = nodeRow(nodes.find((n) => n.host.name === name)!);
      expect([by[name].status, by[name].label]).toEqual([node.status, node.label]);
    }
    for (const name of ["ghost", "roamer"]) expect(by[name].status).toBe(machineRows(nodes).find((r) => r.name === name)!.state);
  });

  it("offers Deploy only where the command bar would: never on a stopped machine or one whose definition does not validate (e)", () => {
    expect(by.wiki.action).toBeNull();
    expect(by.blog.action).toBeNull();
  });

  it("has nothing on a calm day", () => {
    const calm = lab([installation("pve01", [machine("apps", "pve01", [service("fleet")])])], [check("home/pve01/apps/fleet", "https://fleet.test/", "up")]);
    expect(downNow({ nodes: calm, repository: repository() })).toEqual([]);
    expect(listsSay(calm)).toEqual([]);
  });
});

it("says why a node that answers cannot take a machine, not that its size is not known (d)", () => {
  const [untrusted] = lab([installation("new-node", [], { trust: { endpoints: ["x"], untrusted: ["x"], trustedAt: null, trustedBy: null, managementChanged: false } })]);
  const room: Room = { node: untrusted, eligible: false, fits: false, over: 0, short: 0, left: 0 } as Room;
  expect(verdictOf(room, false)).toMatchObject({ status: "awaiting-approval", label: "Needs trust: plans wait until you trust it" });
  const [undeclared] = lab([installation("loose", [], { hosts: [{ ...installation("loose").hosts[0], declared: false }] })]);
  expect(verdictOf({ ...room, node: undeclared }, false)).toMatchObject({ label: "Not declared in installation.yaml" });
});
