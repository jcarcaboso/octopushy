import { describe, expect, it } from "vitest";
import type { Agent, GuestSummary, InstallationSummary, Inventory, ObservedHost, Repository, RunSummary, ServiceSummary, UptimeCheck } from "../api/types";
import { downNow, formatAge, worstTone } from "./downNow";
import { buildTree } from "./inventory";

const at = "2026-12-06T08:00:00Z";

const run = (id: string, status: string, detail: string | null = null): RunSummary => ({
  id, number: Number(id.replace(/\D/g, "")) || 1, operation: "pipeline", resourceId: "r", resourceKind: "service", address: "home/pve01/web/app",
  status, detail, reason: "manual", commit: null, createdAt: at, startedAt: at, finishedAt: status === "running" ? null : at, currentStep: null,
  waiting: null, steps: [], canCancel: false,
});

const service = (machine: string, name: string, extra: Partial<ServiceSummary> = {}): ServiceSummary => ({
  id: `svc-${name}`, address: `home/pve01/${machine}/${name}`, name, status: "in-sync", statusDetail: null, valid: true, activeRun: null,
  lastRun: null, workflow: null, group: null, links: [], names: [], icon: null, ...extra,
});

const machine = (name: string, services: ServiceSummary[] = [], extra: Partial<GuestSummary> = {}, node = "pve01"): GuestSummary => ({
  id: `guest-${name}`, address: `home/${node}/${name}`, name, host: node, vmid: 100, lifecycle: "active", status: "in-sync", statusDetail: null,
  valid: true, activeRun: null, lastRun: null, workflow: null, type: "vm", accessAddress: null, links: [],
  observed: { vmid: 100, name, host: node, status: "running", template: false, tags: [], maxCpu: 2, maxMemoryBytes: null, uptimeSeconds: null, managedBy: null, managedById: null, kind: "qemu" },
  services: services.map((s) => ({ ...s, address: `home/${node}/${name}/${s.name}` })),
  ...extra,
});

const host = (name: string, online: boolean, mac: string | null = null): ObservedHost => ({
  name, declared: true, online, cpu: null, maxCpu: null, memoryBytes: null, maxMemoryBytes: null, uptimeSeconds: null, concurrentOperations: null,
  endpoint: `https://${name}:8006/`, wakeOnLanMac: mac,
});

const installation = (name: string, guests: GuestSummary[], online = true, extra: Partial<InstallationSummary> = {}): InstallationSummary => ({
  id: name, address: `home/${name}`, name, type: "standalone", endpoint: `https://${name}:8006/`, valid: true, managed: true, issueCount: 0,
  observedAt: null, observeError: null, observeErrorAt: null, observeBlockReason: null, observing: false, observeWaiting: null, proxmoxVersion: null,
  hosts: [host(name, online, online ? null : "a8:a1:59:3c:0e:72")], guests, unmanagedCount: 0, unmanagedGuests: [],
  trust: { endpoints: [], untrusted: [], trustedAt: null, trustedBy: null, managementChanged: false },
  ...extra,
});

const check = (kind: string, resource: string | null, url: string, status: string, installationAddress = "home/pve01", detail: string | null = null): UptimeCheck => ({
  key: `${kind}|${resource}|${url}`, kind, installation: installationAddress, host: null, resource, url, status, detail, since: "2026-12-06T07:00:00Z",
  checkedAt: null, elapsedMs: null, agent: null, uptime: { day: null, week: null, month: null }, beats: "", latency: [], daily: [],
});

const agent = (name: string, connected: boolean, guestAddress: string | null = null): Agent => ({
  id: `agent-${name}`, name, labels: [], maxConcurrency: 1, disabled: false, connected, enrolledAt: at, lastSeenAt: "2026-12-03T08:00:00Z",
  version: null, executors: [], toolRuntime: null, certificateExpiresAt: at, runningAttempts: 0, work: [],
  guest: guestAddress ? { resourceId: "x", address: guestAddress, declaredVersion: null } : null,
  update: { state: "idle" } as unknown as Agent["update"], draining: false, reportsReachability: false,
});

const inventoryOf = (...installations: InstallationSummary[]): Inventory => ({
  revision: null,
  labs: [{ id: "lab", address: "home", name: "Home", valid: true, issues: [], installations }],
});

const repository = (extra: Partial<Repository> = {}): Repository => ({
  url: "https://git.example.org/lab.git", branch: "main", pollSeconds: 60, credentialKind: "none", credentialUsername: null, credentialSet: false,
  lastFetchAt: at, lastFetchError: null, headCommit: null, revision: null, ...extra,
});

/** A bad day: a failed deploy, a link down, one slow-ish (some checks down), a machine that failed, a node offline, an agent away. */
function badDay() {
  const failedRun = run("run-215", "failed", "port 8412 is already allocated");
  const uncertain = run("run-211", "uncertain", "lost its agent mid-apply");
  const pve01 = installation("pve01", [
    machine("apps", [
      service("apps", "fleet", { status: "failed", lastRun: failedRun }),
      service("apps", "plane"),
      service("apps", "outline"),
      service("apps", "vault"),
    ]),
    machine("gocd", [], { status: "failed", lastRun: { ...failedRun, id: "run-212", number: 212, status: "failed" } }),
    machine("cold", [service("cold", "wiki")], { observed: { ...machine("x").observed!, status: "stopped" } }),
  ]);
  const korriban = installation(
    "korriban",
    [
      machine("krb-dns", [service("krb-dns", "dns")], {}, "korriban"),
      machine("krb-crt", [], { status: "uncertain", lastRun: uncertain }, "korriban"),
    ],
    false,
    { observeError: "no route to host" },
  );
  const checks = [
    check("service-http", "home/pve01/apps/plane", "https://plane.test/", "down", "home/pve01", "HTTP 502"),
    check("service-http", "home/pve01/apps/outline", "https://outline.test/a", "down"),
    check("service-http", "home/pve01/apps/outline", "https://outline.test/b", "up"),
    check("service-http", "home/pve01/cold/wiki", "https://wiki.test/", "down"),
    check("proxmox-api", null, "https://korriban:8006/", "down", "home/korriban"),
  ];
  const nodes = buildTree(inventoryOf(pve01, korriban), { checks } as never);
  return {
    nodes,
    agents: [agent("laptop", false), agent("krb-agent", false, "home/korriban/krb-dns"), agent("pve01-agent", true)],
    missing: [
      { key: "vault/admin_token", usedBy: ["home/pve01/apps/vault"], mustBePlain: false },
      { key: "plane/s3", usedBy: ["home/pve01/apps/plane"], mustBePlain: false },
      { key: "stray/key", usedBy: ["elsewhere/thing"], mustBePlain: false },
      { key: "system/internal", usedBy: [], mustBePlain: false },
    ],
    repository: repository({ lastFetchError: "fatal: could not read from remote\nexit status 128" }),
  };
}

describe("Down now", () => {
  it("lists services first, then machines, nodes, agents, keys and a failed fetch; in a kind, failed before degraded", () => {
    const rows = downNow(badDay());
    expect(rows.map((r) => `${r.kind} ${r.name} ${r.status}`)).toEqual([
      "service fleet failed",
      "service plane down",
      "service wiki down",
      // Both caution: in the tree's order, the key nobody set after what the checks say.
      "service outline degraded",
      "service vault not-set",
      "machine gocd failed",
      "node korriban offline",
      "agent laptop offline",
      "variable key not-set",
      "repo Repository failed",
    ]);
  });

  it("folds an offline node's machines, services and agents into its row, with what needs its own decision inside", () => {
    const korriban = downNow(badDay()).find((r) => r.kind === "node")!;
    expect(korriban.carried).toEqual(["krb-dns", "krb-agent"]);
    expect(korriban.cause).toBe("https://korriban:8006/ does not answer");
    expect(korriban.children.map((c) => [c.name, c.status, c.action?.label])).toEqual([["krb-crt", "uncertain", "Open run"]]);
    // Nothing on it is a row of its own, and its agent is not counted twice.
    const names = downNow(badDay()).map((r) => r.name);
    expect(names).not.toContain("dns");
    expect(names).not.toContain("krb-agent");
  });

  it("gives each row one action that exists, or none", () => {
    const rows = Object.fromEntries(downNow(badDay()).map((r) => [r.name, r.action]));
    expect(rows.fleet).toEqual({ kind: "run", label: "Open run", runId: "run-215" });
    expect(rows.plane).toMatchObject({ kind: "deploy", label: "Deploy", serviceId: "svc-plane" });
    // Nothing deploys on a stopped machine.
    expect(rows.wiki).toBeNull();
    expect(rows.vault).toEqual({ kind: "link", label: "Set", to: "/vault?peek=vault/admin_token" });
    expect(rows.gocd).toEqual({ kind: "run", label: "Open run", runId: "run-212" });
    expect(rows.korriban).toMatchObject({ kind: "wake", label: "Wake", installationId: "korriban" });
    expect(rows.laptop).toEqual({ kind: "link", label: "Agents", to: "/system/agents" });
    expect(rows.key).toMatchObject({ label: "Set" });
    expect(rows.Repository).toEqual({ kind: "sync", label: "Sync again" });
  });

  it("opens a node of an installation with several hosts by the node's own id, as Nodes names it", () => {
    const cluster = installation("lab", [], true, { hosts: [host("alpha", true), host("beta", false)] });
    const row = downNow({ nodes: buildTree(inventoryOf(cluster), { checks: [] } as never) }).find((r) => r.kind === "node")!;
    expect([row.name, row.to]).toEqual(["beta", "/nodes?peek=lab~beta"]);
  });

  it("puts a key nobody set on the thing that uses it, once, and never a system key", () => {
    const rows = downNow(badDay());
    // plane is already down: its row stays the one row for plane.
    expect(rows.filter((r) => r.name === "plane").map((r) => r.status)).toEqual(["down"]);
    expect(rows.find((r) => r.name === "vault")).toMatchObject({ cause: "vault/admin_token is not set", to: "/services?peek=svc-vault" });
    expect(rows.find((r) => r.kind === "variable")).toMatchObject({ name: "key", cause: "stray/key, used by elsewhere/thing" });
    expect(rows.some((r) => r.cause.includes("system/"))).toBe(false);
  });

  it("says why in a few words, and since when", () => {
    const rows = Object.fromEntries(downNow(badDay()).map((r) => [r.name, r]));
    expect(rows.fleet.cause).toBe("Run #215 failed: port 8412 is already allocated");
    expect(rows.plane.cause).toBe("https://plane.test/ answers HTTP 502");
    expect(rows.plane.since).toBe("2026-12-06T07:00:00Z");
    expect(rows.Repository.cause).toBe("fatal: could not read from remote");
    expect(rows.laptop.since).toBe("2026-12-03T08:00:00Z");
  });

  it("is worked out from current state alone: a row leaves when its condition clears, and a calm lab has none", () => {
    const day = badDay();
    expect(downNow(day).some((r) => r.name === "plane")).toBe(true);
    const fixed = buildTree(
      inventoryOf(installation("pve01", [machine("apps", [service("apps", "plane")])])),
      { checks: [check("service-http", "home/pve01/apps/plane", "https://plane.test/", "up")] } as never,
    );
    expect(downNow({ nodes: fixed, agents: [agent("pve01-agent", true)], missing: [], repository: repository() })).toEqual([]);
    // A failed fetch while a sync runs is not shown: the sync says how it goes.
    expect(downNow({ nodes: fixed, repository: repository({ lastFetchError: "x", sync: { phase: "fetch", startedAt: at, commit: null, subject: null, author: null } }) })).toEqual([]);
    // No repository is not a failure here; the sync control says it.
    expect(downNow({ nodes: fixed, repository: repository({ url: null, lastFetchError: "x" }) })).toEqual([]);
  });

  it("carries a row leading to Agents, in the caution tone, while nothing checks uptime", () => {
    const fixed = buildTree(inventoryOf(installation("pve01", [machine("apps", [service("apps", "plane")])])), { checks: [] } as never);
    const rows = downNow({ nodes: fixed, checking: false });
    expect(rows.map((r) => [r.key, r.status, r.action])).toEqual([["uptime", "not-checking", { kind: "link", label: "Agents", to: "/system/agents" }]]);
    expect(worstTone(rows)).toBe("caution");
    expect(downNow({ nodes: fixed, checking: true })).toEqual([]);
  });

  it("turns red when anything failed or is down, else caution", () => {
    const rows = downNow(badDay());
    expect(worstTone(rows)).toBe("fail");
    expect(worstTone(rows.filter((r) => r.status === "degraded" || r.status === "not-set"))).toBe("caution");
  });
});

it("says how long ago in the fewest characters", () => {
  const now = Date.parse(at);
  expect(formatAge("2026-12-06T07:59:18Z", now)).toBe("42 s");
  expect(formatAge("2026-12-06T07:10:00Z", now)).toBe("50 min");
  expect(formatAge("2026-12-06T03:00:00Z", now)).toBe("5 h");
  expect(formatAge("2026-12-04T08:00:00Z", now)).toBe("2 d");
  expect(formatAge(null, now)).toBeNull();
});
