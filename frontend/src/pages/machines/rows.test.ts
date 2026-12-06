import { describe, expect, it } from "vitest";
import type { GuestSummary, Inventory, ObservedGuest, RunSummary, UptimeCheck } from "../../api/types";
import { buildTree } from "../../lib/inventory";
import { guest, inventoryOf, service } from "../../test/inventory";
import { kindText, machineMark, machineRank, machineRows, sizeText } from "./rows";

const run = (status: string, extra: Partial<RunSummary> = {}): RunSummary => ({
  id: `run-${status}`, number: 7, operation: "provision", resourceId: "guest", resourceKind: "guest", address: "home/pve01/x", status,
  detail: null, reason: "revision", commit: null, createdAt: "2026-11-12T08:00:00Z", startedAt: null, finishedAt: null, currentStep: null,
  waiting: null, steps: [], canCancel: false, ...extra,
});

const observed = (extra: Partial<ObservedGuest> = {}): ObservedGuest => ({
  vmid: 100, name: "x", host: "pve01", status: "running", template: false, tags: [], maxCpu: 2, maxMemoryBytes: 4 * 1024 ** 3,
  uptimeSeconds: 60, managedBy: null, managedById: null, kind: "qemu", ...extra,
});

const ssh = (resource: string, status: string, detail: string | null = null): UptimeCheck => ({
  key: `guest-ssh|${resource}`, kind: "guest-ssh", installation: "home/pve01", host: "pve01", resource, url: "ssh://10.0.0.9:22", status, detail,
  since: null, checkedAt: null, elapsedMs: null, agent: null, uptime: { day: 100, week: 100, month: 98 }, beats: "", latency: [], daily: [],
});

const m = (name: string, extra: Partial<GuestSummary> = {}, services: Parameters<typeof guest>[1] = []) => ({ ...guest(name, services), observed: observed({ name }), ...extra });

function rowsOf(guests: GuestSummary[], checks: UptimeCheck[] = [], edit: (i: Inventory) => Inventory = (i) => i) {
  return machineRows(buildTree(edit(inventoryOf(guests)), { checking: true, intervalSeconds: 60, generatedAt: "", checks }));
}

describe("machine rows", () => {
  it("says a failed provision, a run that waits, a running one and a machine that does not answer in words", () => {
    const rows = rowsOf(
      [
        m("failed", { status: "failed", lastRun: run("failed", { detail: "Storage local-lvm is full." }) }),
        m("waiting", { status: "awaiting-approval", activeRun: run("awaiting-approval", { changes: [{ name: "memory", before: "4 GiB", after: "8 GiB" }] }) }),
        m("busy", { status: "running", activeRun: run("running", { operation: "configure" }) }),
        m("down"),
        m("fine"),
      ],
      [ssh("home/pve01/down", "down", "Connection refused")],
    );
    const by = (name: string) => rows.find((r) => r.name === name)!;
    expect([by("failed").state, by("failed").cause, by("failed").attention]).toEqual(["failed", "Provision #7 failed: Storage local-lvm is full.", true]);
    expect([by("waiting").state, by("waiting").cause]).toEqual(["awaiting-approval", "Provision #7 waits for you: memory 8 GiB"]);
    expect([by("busy").state, by("busy").cause, by("busy").attention]).toEqual(["running", "Configure #7 is running", false]);
    expect([by("down").state, by("down").cause]).toEqual(["down", "10.0.0.9:22 does not answer: Connection refused"]);
    expect([by("fine").state, by("fine").cause, by("fine").attention]).toEqual(["in-sync", null, false]);
    // Worst first: failed, down, waiting, busy, fine.
    expect([...rows].sort((a, b) => machineRank(a) - machineRank(b)).map((r) => r.name)).toEqual(["failed", "down", "waiting", "busy", "fine"]);
  });

  it("says Node offline for every machine on a node that does not answer, before anything else", () => {
    const rows = rowsOf([m("a", { status: "failed", lastRun: run("failed") }), m("b")], [], (inv) => {
      const installation = inv.labs[0].installations[0];
      installation.hosts = [{ name: "pve01", declared: true, online: false, cpu: null, maxCpu: null, memoryBytes: null, maxMemoryBytes: null, uptimeSeconds: null, concurrentOperations: null, endpoint: null }];
      return inv;
    });
    expect(rows.map((r) => [r.state, r.cause, r.attention, r.canRun])).toEqual([
      ["node-offline", "pve01 is offline", true, false],
      ["node-offline", "pve01 is offline", true, false],
    ]);
  });

  it("says when Proxmox lost the machine or has it on another node", () => {
    const drift = { vmid: 100, declaredHost: "pve01", observedAt: "2026-11-13T08:00:00Z" };
    const [gone, moved] = rowsOf([
      m("gone", { drift: { ...drift, kind: "missing", observedHost: null, detail: "VMID 100 was not on any host." } }),
      m("moved", { drift: { ...drift, kind: "moved", observedHost: "pve02", detail: "VMID 100 is on pve02." } }),
    ]);
    expect([gone.state, gone.cause, gone.attention]).toEqual(["gone", "VMID 100 was not on any host.", true]);
    expect([moved.state, moved.cause]).toEqual(["moved", "On pve02: VMID 100 is on pve02."]);
  });

  it("gives Home, Nodes and a node's panel the same state as the list, and no mark for a fine, idle machine", () => {
    const drift = { vmid: 100, declaredHost: "pve01", observedAt: "2026-11-13T08:00:00Z" };
    const guests = [
      // Busy with a run though its last one failed: the list says running, so does everything else.
      m("busy", { status: "failed", lastRun: run("failed"), activeRun: run("running") }),
      m("partly"),
      m("gone", { drift: { ...drift, kind: "missing", observedHost: null, detail: "VMID 100 was not on any host." } }),
      m("stopped", { observed: observed({ name: "stopped", status: "stopped" }) }),
      m("fine"),
    ];
    const checks = [ssh("home/pve01/partly", "down"), { ...ssh("home/pve01/partly", "up"), key: "guest-http|home/pve01/partly", kind: "guest-http" }];
    const tree = buildTree(inventoryOf(guests), { checking: true, intervalSeconds: 60, generatedAt: "", checks });
    const rows = machineRows(tree);
    for (const entry of tree[0].machines) {
      const row = rows.find((r) => r.id === entry.guest.id)!;
      expect(machineMark(entry, tree[0])).toMatchObject({ status: row.state, label: row.stateLabel, attention: row.attention });
    }
    const marks = Object.fromEntries(tree[0].machines.map((e) => [e.guest.name, machineMark(e, tree[0])]));
    expect(marks.busy).toMatchObject({ status: "running", shown: true });
    expect(marks.partly).toMatchObject({ status: "down", label: "Partly down", shown: true });
    expect(marks.gone).toMatchObject({ status: "gone", attention: true, shown: true });
    expect(marks.stopped).toMatchObject({ status: "stopped", attention: false, shown: true });
    expect(marks.fine).toMatchObject({ status: "in-sync", shown: false });
  });

  it("counts its services and keeps the worst of those that need attention", () => {
    const [row, calm] = rowsOf([
      m("web", {}, [
        service("a", []),
        service("b", [], { status: "awaiting-approval" }),
        service("c", [], { status: "failed" }),
        service("gone", [], { status: "retired" }),
      ]),
      m("calm", {}, [service("d", [])]),
    ]);
    expect(row.services.map((s) => s.service.name)).toEqual(["c", "b", "a"]);
    expect([row.worst?.service.name, row.worst?.state]).toEqual(["c", "failed"]);
    // The machine's own state stays its own.
    expect(row.state).toBe("in-sync");
    expect([calm.services.length, calm.worst]).toEqual([1, null]);
  });

  it("takes a running managed machine as able to run an action, and not a stopped or busy one", () => {
    const rows = rowsOf([m("up"), m("stopped", { observed: observed({ status: "stopped" }) }), m("busy", { activeRun: run("queued") })]);
    expect(rows.map((r) => [r.name, r.state, r.canRun])).toEqual([
      ["up", "in-sync", true],
      ["stopped", "stopped", false],
      ["busy", "running", false],
    ]);
  });

  it("lists the machines Proxmox reports that nothing manages after the managed ones, as Unmanaged or Stopped", () => {
    const rows = rowsOf([m("web")], [], (inv) => {
      inv.labs[0].installations[0].unmanagedGuests = [observed({ vmid: 9000, name: "template", status: "stopped", kind: "lxc" }), observed({ vmid: 101, name: "haos" })];
      return inv;
    });
    expect(rows.map((r) => [r.name, r.state, r.guest === null, r.noun])).toEqual([
      ["web", "in-sync", false, "VM"],
      ["template", "stopped", true, "container"],
      ["haos", "unmanaged", true, "VM"],
    ]);
    expect(machineRank(rows[2])).toBeGreaterThan(machineRank(rows[0]));
    expect(kindText(rows[1])).toBe("Container 9000");
  });

  it("writes the size Proxmox reports", () => {
    expect(sizeText(2, 4 * 1024 ** 3)).toBe("2 cores · 4 GiB");
    expect(sizeText(1, 1.5 * 1024 ** 3)).toBe("1 core · 1.5 GiB");
    expect(sizeText(1, 512 * 1024 ** 2)).toBe("1 core · 512 MiB");
    expect(sizeText(null, null)).toBeNull();
  });
});
