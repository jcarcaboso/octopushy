import type { GuestSummary, InstallationDetail, InstallationSummary, Inventory, ObservedGuest, ObservedHost, RunSummary } from "../api/types";
import { guest } from "./inventory";
import { runDetail } from "./runs";
import { mockApi, type RecordedRequest } from "./utils";

// A lab of three nodes for Nodes, a node's panel and page, and New machine: pve01 roomy and busy with runs, small
// over-committed on cores, korriban offline with Wake-on-LAN.

export const GiB = 1024 ** 3;

const run = (id: string, number: number, status: string): RunSummary => ({ ...runDetail().run, id, number, status });

export const observed = (vmid: number, name: string, cores: number, memoryGiB: number, extra: Partial<ObservedGuest> = {}): ObservedGuest => ({
  vmid, name, host: null, status: "running", template: false, tags: [], maxCpu: cores, maxMemoryBytes: memoryGiB * GiB, uptimeSeconds: 3600,
  managedBy: null, managedById: null, kind: "qemu", ...extra,
});

/** A managed machine on a host, with the size Proxmox reports for it. */
export function machine(name: string, host: string, cores: number | null, memoryGiB: number, extra: Partial<GuestSummary> = {}): GuestSummary {
  const base = guest(name, []);
  return {
    ...base, address: `home/${host}/${name}`, host,
    observed: cores === null ? null : observed(base.vmid ?? 100, name, cores, memoryGiB, { host, managedBy: `home/${host}/${name}`, managedById: base.id }),
    ...extra,
  };
}

export function hostOf(name: string, extra: Partial<ObservedHost> = {}): ObservedHost {
  return { name, declared: true, online: true, cpu: 0.23, maxCpu: 16, memoryBytes: 41 * GiB, maxMemoryBytes: 128 * GiB, uptimeSeconds: 38 * 86400,
    concurrentOperations: 2, endpoint: `https://${name}.lan:8006/`, ...extra };
}

export function installation(name: string, extra: Partial<InstallationSummary> = {}): InstallationSummary {
  return {
    id: `inst-${name}`, address: `home/${name}`, name, type: "standalone", endpoint: `https://${name}.lan:8006/`, valid: true, managed: true, issueCount: 0,
    observedAt: "2026-12-06T08:00:00Z", observeError: null, observeErrorAt: null, observeBlockReason: null, observing: false, observeWaiting: null,
    proxmoxVersion: "9.0.11", hosts: [hostOf(name)], guests: [], unmanagedCount: 0, unmanagedGuests: [],
    trust: { endpoints: [`https://${name}.lan:8006/`], untrusted: [], trustedAt: "2026-11-01T08:00:00Z", trustedBy: "ops", managementChanged: false },
    ...extra,
  };
}

export const pve01 = () =>
  installation("pve01", {
    guests: [
      machine("bb", "pve01", 2, 8, { status: "awaiting-approval", activeRun: run("run-49", 49, "awaiting-approval") }),
      machine("media", "pve01", 4, 8, { status: "failed", lastRun: run("run-44", 44, "failed") }),
      machine("pbs", "pve01", 2, 4),
    ],
    unmanagedCount: 1,
    unmanagedGuests: [
      observed(130, "Legacy App", 2, 4, { host: "pve01" }),
      observed(9000, "fedora-44", 2, 2, { host: "pve01", template: true, status: "stopped" }),
    ],
  });

export const small = () =>
  installation("small", {
    hosts: [hostOf("small", { cpu: 0.9, maxCpu: 4, memoryBytes: 7 * GiB, maxMemoryBytes: 8 * GiB, uptimeSeconds: 5 * 86400 })],
    guests: [machine("x", "small", 4, 4), machine("y", "small", 2, 2)],
  });

export const korriban = () =>
  installation("korriban", {
    hosts: [hostOf("korriban", { online: false, cpu: null, memoryBytes: null, maxCpu: 12, maxMemoryBytes: 48 * GiB, uptimeSeconds: null,
      wakeOnLanMac: "a8:a1:59:3c:0e:72" })],
    observeError: "Cannot reach https://korriban.lan:8006/: no route to host",
    observeErrorAt: "2026-12-06T09:00:00Z",
    proxmoxVersion: "8.4.1",
    guests: [machine("nas", "korriban", null, 0)],
  });

export function inventory(installations: InstallationSummary[] = [pve01(), small(), korriban()]): Inventory {
  return { revision: null, labs: [{ id: "lab", address: "home", name: "Home", valid: true, issues: [], installations }] };
}

export function detailOf(summary: InstallationSummary, extra: Partial<InstallationDetail> = {}): InstallationDetail {
  return {
    installation: summary, definitionFile: `labs/home/proxmox/${summary.name}/installation.yaml`, definitionText: "schemaVersion: 1\n", issues: [],
    tokenKey: `proxmox/${summary.name}/token`, verifyTls: true, observedGuests: [], clusterName: null, ...extra,
  };
}

/** The API for a lab of these installations: the inventory, the checks, each installation's detail. */
export function nodesApi(installations: InstallationSummary[] = [pve01(), small(), korriban()], extra: Record<string, (r: RecordedRequest) => unknown> = {}) {
  const handlers: Record<string, (r: RecordedRequest) => unknown> = {
    "GET /api/inventory": () => inventory(installations),
    "GET /api/uptime": () => ({ checks: [] }),
    "GET /api/agents": () => [],
    "GET /api/variables": () => ({ entries: [], missing: [], system: [] }),
    "GET /api/repository": () => ({ url: null, lastFetchError: null }),
  };
  for (const i of installations) handlers[`GET /api/installations/${i.id}`] = () => detailOf(i);
  return mockApi({ ...handlers, ...extra });
}
