import { describe, expect, it } from "vitest";
import type { GuestSummary, ObservedGuest } from "../api/types";
import { allocationOf, findNode, fitOrder, gib, GiB, nodeId, parseFit, upFor, verdicts } from "./capacity";
import type { MachineEntry, NodeEntry } from "./inventory";

const fine = { health: "fine", cause: null, reason: null, since: null, check: null, run: null } as const;

function observed(vmid: number, cores: number | null, memoryGiB: number | null, extra: Partial<ObservedGuest> = {}): ObservedGuest {
  return {
    vmid, name: `vm${vmid}`, host: "h", status: "running", template: false, tags: [], maxCpu: cores,
    maxMemoryBytes: memoryGiB === null ? null : memoryGiB * GiB, uptimeSeconds: 1, managedBy: null, managedById: null, kind: "qemu", ...extra,
  };
}

function machine(id: string, o: ObservedGuest | null): MachineEntry {
  const guest = { id, name: id, address: `home/x/${id}`, observed: o, services: [], status: "in-sync" } as unknown as GuestSummary;
  return { key: guest.address, guest, checks: [], liveness: "none", state: fine, rolled: { health: "fine", problem: 0, degraded: 0, waiting: 0 }, services: [] };
}

function node(name: string, opts: { cores: number; memoryGiB: number; online?: boolean; managed?: boolean; machines?: MachineEntry[];
  unmanaged?: ObservedGuest[]; hosts?: number }): NodeEntry {
  const host = { name, declared: true, online: opts.online ?? true, cpu: 0.1, maxCpu: opts.cores, memoryBytes: GiB, maxMemoryBytes: opts.memoryGiB * GiB,
    uptimeSeconds: 100, concurrentOperations: null, endpoint: null };
  const installation = { id: `inst-${name}`, address: `home/${name}`, name, managed: opts.managed ?? true, valid: true, trust: { untrusted: [] },
    hosts: Array.from({ length: opts.hosts ?? 1 }, () => host) } as unknown as NodeEntry["installation"];
  return {
    key: `home/${name}/${name}`, installation, host, checks: [], liveness: "none", state: fine, rolled: { health: "fine", problem: 0, degraded: 0, waiting: 0 },
    machines: opts.machines ?? [], unmanaged: (opts.unmanaged ?? []).map((guest) => ({ key: `u${guest.vmid}`, guest })),
  };
}

describe("allocation", () => {
  it("adds up the cores and memory of managed and unmanaged machines, leaving templates and unsized machines out", () => {
    const n = node("a", {
      cores: 16, memoryGiB: 64,
      machines: [machine("m1", observed(101, 4, 8)), machine("m2", observed(102, 2, 4)), machine("new", null)],
      unmanaged: [observed(100, 2, 4), observed(9000, 2, 2, { template: true })],
    });
    expect(allocationOf(n)).toEqual({ cores: 8, memoryBytes: 16 * GiB, machines: 3, unmanaged: 1, unsized: 1 });
  });
});

describe("the size check", () => {
  const roomy = node("roomy", { cores: 8, memoryGiB: 64, machines: [machine("m", observed(1, 7, 8))] });
  const tight = node("tight", { cores: 32, memoryGiB: 16, machines: [machine("m", observed(2, 2, 12))] });
  const fitsWithin = node("within", { cores: 32, memoryGiB: 32, machines: [machine("m", observed(3, 2, 20))] });
  const offline = node("off", { cores: 64, memoryGiB: 256, online: false });

  it("lets memory decide: a node short of memory does not fit, whatever its cores", () => {
    const v = verdicts([tight], { cores: 1, memoryGiB: 8 });
    expect(v.get(tight.key)).toMatchObject({ fits: false, label: "4 GiB short", status: "cancelled" });
  });

  it("says cores over the node's total in words, in the caution tone, and still fits", () => {
    const v = verdicts([roomy], { cores: 4, memoryGiB: 8 });
    expect(v.get(roomy.key)).toMatchObject({ fits: true, best: true, label: "Best fit, 3 cores over", status: "slow" });
  });

  it("marks one best fit: within its cores before going over, then the most memory left", () => {
    const want = { cores: 4, memoryGiB: 8 };
    const v = verdicts([roomy, tight, fitsWithin, offline], want);
    expect(v.get(fitsWithin.key)).toMatchObject({ fits: true, best: true, label: "Best fit", status: "up" });
    expect(v.get(roomy.key)).toMatchObject({ fits: true, best: false, label: "Fits, 3 cores over" });
    expect([...v.values()].filter((x) => x.best)).toHaveLength(1);
    expect(fitOrder([offline, tight, roomy, fitsWithin], want).map((r) => r.node.host.name)).toEqual(["within", "roomy", "tight", "off"]);
  });

  it("never fits an offline node, however much room it has", () => {
    const v = verdicts([offline], { cores: 1, memoryGiB: 1 });
    expect(v.get(offline.key)).toMatchObject({ fits: false, best: false, label: "Offline", status: "offline" });
  });

  it("never offers a node Octopushy only observes", () => {
    const observedOnly = node("obs", { cores: 64, memoryGiB: 256, managed: false });
    expect(verdicts([observedOnly], { cores: 1, memoryGiB: 1 }).get(observedOnly.key)).toMatchObject({ fits: false, label: "Observed only" });
  });

  it("reads the size from the address and refuses anything else", () => {
    expect(parseFit("4,8")).toEqual({ cores: 4, memoryGiB: 8 });
    expect(parseFit("0,8")).toBeNull();
    expect(parseFit("4")).toBeNull();
    expect(parseFit(null)).toBeNull();
  });
});

describe("figures and ids", () => {
  it("writes GiB and uptime short", () => {
    expect(gib(41.23 * GiB)).toBe("41.2");
    expect(gib(128 * GiB)).toBe("128");
    expect(gib(8 * GiB)).toBe("8");
    expect(upFor(38 * 86400 + 5)).toBe("38 d");
    expect(upFor(null)).toBeNull();
  });

  it("names a node by its installation, with the host when the installation has several", () => {
    const single = node("a", { cores: 1, memoryGiB: 1 });
    const many = node("b", { cores: 1, memoryGiB: 1, hosts: 2 });
    expect(nodeId(single)).toBe("inst-a");
    expect(nodeId(many)).toBe("inst-b~b");
    expect(findNode([single, many], "inst-b")).toBe(many);
  });
});
