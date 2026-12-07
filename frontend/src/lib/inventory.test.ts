import { expect, it } from "vitest";
import type { GuestSummary, Inventory, RunSummary, ServiceSummary, UptimeCheck } from "../api/types";
import { inventoryOf } from "../test/inventory";
import {
  buildTree, byHealth, formatPercent, healthOf, livenessOf, percentOf, proxmoxGuestUrl, proxmoxLink, rollUp,
  type Deployed, type Health,
} from "./inventory";

const check = (status: string, day: number | null = null): UptimeCheck => ({
  key: status, kind: "service-http", installation: "home/pve01", host: "pve01", resource: "home/pve01/web/app", url: "https://app.test/",
  status, detail: null, since: null, checkedAt: null, elapsedMs: null, agent: null, uptime: { day, week: null, month: null },
  beats: "-".repeat(96), latency: [], daily: [],
});

const run = (number: number, status: string, detail: string | null = null): RunSummary => ({
  id: `run-${number}`, number, operation: "configure", resourceId: "r", resourceKind: "guest", address: "home/pve01/web", status, detail,
  reason: "manual", commit: null, createdAt: "2026-11-12T08:00:00Z", startedAt: "2026-11-12T08:01:00Z",
  finishedAt: status === "failed" ? "2026-11-12T08:05:00Z" : null, currentStep: null, waiting: null, steps: [], canCancel: false,
});

const deployed = (status: string, more: Partial<Deployed> = {}): Deployed => ({ status, statusDetail: null, activeRun: null, lastRun: null, ...more });

it("tells one state from the checks and the deploy status, worst first", () => {
  const down = { ...check("down"), url: "https://dns.test/", detail: "HTTP 502", since: "2026-11-12T08:50:00Z" };
  expect(healthOf([down])).toMatchObject({ health: "problem", cause: "down", reason: "https://dns.test/ · HTTP 502", since: down.since, check: down });
  // A failed run is a problem though every check answers.
  const failed = run(491, "failed", "The playbook failed.");
  expect(healthOf([check("up")], deployed("failed", { lastRun: failed, statusDetail: "Run #491 failed." }))).toMatchObject({
    health: "problem", cause: "failed", reason: "Run #491 failed · The playbook failed.", since: failed.finishedAt, run: failed,
  });
  for (const status of ["blocked", "uncertain", "invalid", "missing"]) expect(healthOf([], deployed(status)).health).toBe("problem");
  // Without a run, the status's own detail says it.
  expect(healthOf([], deployed("missing", { statusDetail: "Proxmox does not list it." })).reason).toBe("Proxmox does not list it.");
  expect(healthOf([{ ...down }, check("up")])).toMatchObject({ health: "degraded", reason: "1 of 2 checks down: https://dns.test/ · HTTP 502" });
  // Degraded checks outweigh waiting, and a deploy problem outweighs degraded checks.
  const waiting = run(493, "awaiting-approval", "Approval is manual.");
  expect(healthOf([down, check("up")], deployed("awaiting-approval", { activeRun: waiting })).health).toBe("degraded");
  expect(healthOf([down, check("up")], deployed("failed")).health).toBe("problem");
  expect(healthOf([check("up")], deployed("awaiting-approval", { activeRun: waiting }))).toMatchObject({
    health: "waiting", reason: "Run #493 waits for approval · Approval is manual.", since: waiting.createdAt, run: waiting,
  });
  expect(healthOf([check("up")], deployed("in-sync")).health).toBe("fine");
  expect(healthOf([check("pending")], deployed("running")).health).toBe("fine");
});

it("rolls states up and counts what is not fine below", () => {
  expect(rollUp("fine", ["fine", "waiting", "degraded", "waiting"])).toEqual({ health: "degraded", problem: 0, degraded: 1, waiting: 2 });
  expect(rollUp("problem", ["waiting"])).toEqual({ health: "problem", problem: 0, degraded: 0, waiting: 1 });
  expect(rollUp("fine", []).health).toBe("fine");
});

it("sorts worst first and keeps the order of equals", () => {
  const items: [string, Health][] = [["a", "fine"], ["b", "waiting"], ["c", "problem"], ["d", "fine"], ["e", "degraded"], ["f", "problem"]];
  expect(byHealth(items, ([, h]) => h).map(([n]) => n)).toEqual(["c", "f", "e", "b", "a", "d"]);
});

const service = (guest: string, name: string, status = "in-sync"): ServiceSummary => ({
  id: name, address: `${guest}/${name}`, name, status, statusDetail: null, valid: true, activeRun: null, lastRun: null, workflow: null, group: null,
  links: [], names: [], icon: null,
});

const guest = (name: string, status: string, services: ServiceSummary[] = []): GuestSummary => ({
  id: name, address: `home/pve01/${name}`, name, host: "pve01", vmid: 100, lifecycle: "active", status, statusDetail: null, valid: true,
  observed: null, activeRun: null, lastRun: null, workflow: null, type: "vm", accessAddress: null, services, links: [],
});

function tree(guests: GuestSummary[]) {
  const inventory: Inventory = {
    revision: null,
    labs: [{
      id: "lab", address: "home", name: "Home", valid: true, issues: [],
      installations: [{
        id: "pve01", address: "home/pve01", name: "pve01", type: "standalone", endpoint: null, valid: true, managed: true, issueCount: 0,
        observedAt: null, observeError: null, observeErrorAt: null, observeBlockReason: null, observing: false, observeWaiting: null,
        proxmoxVersion: null, hosts: [], guests, unmanagedCount: 0, unmanagedGuests: [],
        trust: { endpoints: [], untrusted: [], trustedAt: null, trustedBy: null, managementChanged: false },
      }],
    }],
  };
  return buildTree(inventory, undefined);
}

it("rolls a service's problem up to its machine and node", () => {
  const nodes = tree([
    guest("web", "in-sync"),
    guest("ai", "awaiting-approval"),
    guest("dns", "in-sync", [service("home/pve01/dns", "exporter"), service("home/pve01/dns", "technitium", "failed")]),
  ]);
  const [node] = nodes;
  expect(node.state.health).toBe("fine");
  expect(node.rolled).toEqual({ health: "problem", problem: 1, degraded: 0, waiting: 1 });
  const dns = node.machines[2];
  expect(dns.state.health).toBe("fine");
  expect(dns.rolled).toEqual({ health: "problem", problem: 1, degraded: 0, waiting: 0 });

});

it("rolls checks up: all up, all down, some of each, waiting, or nothing to check", () => {
  expect(livenessOf([])).toBe("none");
  expect(livenessOf([check("pending")])).toBe("pending");
  expect(livenessOf([check("up"), check("pending")])).toBe("up");
  expect(livenessOf([check("down"), check("down")])).toBe("down");
  expect(livenessOf([check("down"), check("up")])).toBe("degraded");
});

it("reports the lowest percentage, and formats it", () => {
  expect(percentOf([check("up", 99.5), check("up", 100), check("pending")], "day")).toBe(99.5);
  expect(percentOf([check("pending")], "day")).toBeNull();
  expect(formatPercent(100)).toBe("100%");
  expect(formatPercent(99.987)).toBe("99.99%");
  expect(formatPercent(97.25)).toBe("97.3%");
  expect(formatPercent(0)).toBe("0.00%");
  expect(formatPercent(null)).toBe("—");
});

it("links a guest in Proxmox's interface", () => {
  expect(proxmoxGuestUrl("https://10.0.0.2:8006", "lxc", 120)).toBe("https://10.0.0.2:8006/#v1:0:=lxc%2F120:4:::::::");
});

it("opens a trusted node's Proxmox in its named tab, and any other in a new tab without window.opener", () => {
  const inventory = inventoryOf([]);
  const installation = inventory.labs[0].installations[0];
  const endpoint = installation.endpoint!;
  installation.hosts = [{ name: "pve01", declared: true, online: true, cpu: null, maxCpu: null, memoryBytes: null, maxMemoryBytes: null, uptimeSeconds: null, concurrentOperations: null, endpoint: null }];
  const link = () => proxmoxLink(buildTree(inventory, undefined)[0]);
  const fresh = { target: "_blank", referrerPolicy: "no-referrer", rel: "noopener noreferrer" };

  // Declared, and never trusted.
  installation.trust = { endpoints: [endpoint], untrusted: [endpoint], trustedAt: null, trustedBy: null, managementChanged: false };
  expect(link()).toEqual(fresh);
  // Trusted.
  installation.trust = { ...installation.trust, untrusted: [], trustedAt: "2026-11-01T00:00:00Z", trustedBy: "ops" };
  expect(link()).toEqual({ target: "proxmox-home-pve01-pve01", referrerPolicy: "no-referrer" });
  // A host endpoint the trust does not cover.
  installation.hosts[0].endpoint = "http://evil.example/";
  expect(link()).toEqual(fresh);
});
