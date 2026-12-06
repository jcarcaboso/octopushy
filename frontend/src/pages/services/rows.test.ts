import { describe, expect, it } from "vitest";
import type { RunSummary } from "../../api/types";
import { buildTree } from "../../lib/inventory";
import { check, guest, inventoryOf, service } from "../../test/inventory";
import { serviceRows, stateRank, tucked } from "./rows";

const run = (status: string, extra: Partial<RunSummary> = {}): RunSummary => ({
  id: `run-${status}`, number: 7, operation: "pipeline", resourceId: "svc", resourceKind: "service", address: "home/pve01/web/x", status,
  detail: null, reason: "revision", commit: null, createdAt: "2026-11-12T08:00:00Z", startedAt: null, finishedAt: null, currentStep: null,
  waiting: null, steps: [], canCancel: false, ...extra,
});

function rowsOf(services: Parameters<typeof guest>[1], checks = [] as ReturnType<typeof check>[]) {
  return serviceRows(buildTree(inventoryOf([guest("web", services)]), { checking: true, intervalSeconds: 60, generatedAt: "", checks }));
}

describe("service rows", () => {
  it("says a failed deploy, a run that waits and a link down in words", () => {
    const [failed, waiting, down, partly] = rowsOf(
      [
        service("a", ["https://a.example.org/"], { status: "failed", lastRun: run("failed", { detail: "Port 8412 is already allocated." }) }),
        service("b", ["https://b.example.org/"], { status: "awaiting-approval", activeRun: run("awaiting-approval", { changes: [{ name: "image", before: "1.0", after: "1.1" }] }) }),
        service("c", ["https://c.example.org/"]),
        service("d", ["https://d.example.org/", "https://d2.example.org/"]),
      ],
      [
        { ...check("home/pve01/web/c", "https://c.example.org/", "down"), detail: "HTTP 502" },
        check("home/pve01/web/d", "https://d.example.org/", "down"),
        check("home/pve01/web/d", "https://d2.example.org/"),
      ],
    );
    expect([failed.state, failed.cause]).toEqual(["failed", "Pipeline #7 failed: Port 8412 is already allocated."]);
    expect([waiting.state, waiting.cause]).toEqual(["awaiting-approval", "Pipeline #7 waits for you: image 1.1"]);
    expect([down.state, down.cause]).toEqual(["down", "c.example.org does not answer: HTTP 502"]);
    expect([partly.state, partly.stateLabel, partly.attention]).toEqual(["down", "Partly down", true]);
  });

  it("puts a service of an offline node as Node offline, and a running one as busy, not needing attention", () => {
    const tree = buildTree(inventoryOf([guest("web", [service("a", []), service("b", [], { status: "running", activeRun: run("running") })])]), undefined);
    const offline = serviceRows([{ ...tree[0], host: { ...tree[0].host, online: false } }]);
    expect(offline.map((r) => r.state)).toEqual(["node-offline", "node-offline"]);
    const [fine, busy] = serviceRows(tree);
    expect([busy.state, busy.attention]).toEqual(["running", false]);
    expect([fine.state, fine.attention]).toEqual(["in-sync", false]);
  });

  it("ranks failures first and fine last, and tucks only fine services without a link", () => {
    expect(stateRank("failed")).toBeLessThan(stateRank("awaiting-approval"));
    expect(stateRank("awaiting-approval")).toBeLessThan(stateRank("up"));
    const [plain, failing] = rowsOf([service("a", []), service("b", [], { status: "failed" })]);
    expect(tucked(plain)).toBe(true);
    expect(tucked(failing)).toBe(false);
  });

  it("groups by the domain of the first link, and leaves out retired and detached services", () => {
    const rows = rowsOf([
      service("a", ["https://a.home.example.org/"]),
      service("b", ["https://b.home.example.org/"]),
      service("c", []),
      service("old", [], { status: "retired" }),
      service("gone", [], { status: "detached" }),
    ]);
    expect(rows.map((r) => [r.service.name, r.domain])).toEqual([
      ["a", "home.example.org"],
      ["b", "home.example.org"],
      ["c", "No link"],
    ]);
  });
});
