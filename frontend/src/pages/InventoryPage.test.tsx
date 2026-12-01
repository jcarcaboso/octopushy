import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import type { GuestSummary, InstallationSummary, Inventory, ObservedGuest, RunSummary, ServiceSummary, Uptime, UptimeCheck } from "../api/types";
import { mockApi, renderAt } from "../test/utils";
import { InventoryPage } from "./InventoryPage";

const service = (guest: string, name: string, links: string[], names: ServiceSummary["names"] = []): ServiceSummary => ({
  id: `svc-${name}`, address: `${guest}/${name}`, name, status: "in-sync", statusDetail: null, valid: true, activeRun: null, lastRun: null,
  workflow: null, group: null, links, names, icon: null,
});

const guest = (installation: string, host: string, name: string, vmid: number, services: ServiceSummary[] = []): GuestSummary => ({
  id: `guest-${name}`, address: `${installation}/${name}`, name, host, vmid, lifecycle: "active", status: "in-sync", statusDetail: null, valid: true,
  observed: null, activeRun: null, lastRun: null, workflow: { reference: "debian-vm@1", resolved: "debian-vm@1.2" }, type: "vm",
  accessAddress: `10.0.0.${vmid % 250}`, services, links: [],
});

const haos: ObservedGuest = {
  vmid: 100, name: "haos", host: "pve01", status: "running", template: false, tags: [], maxCpu: 2, maxMemoryBytes: 4 * 1024 ** 3,
  uptimeSeconds: 3600, managedBy: null, managedById: null, kind: "qemu",
};

function installation(name: string, endpoint: string, online: boolean, guests: GuestSummary[], unmanaged: ObservedGuest[] = []): InstallationSummary {
  return {
    id: `installation-${name}`, address: `home/${name}`, name, type: "standalone", endpoint, valid: true, managed: true, issueCount: 0,
    observedAt: null, observeError: null, observeErrorAt: null, observeBlockReason: null, observing: false, observeWaiting: null, proxmoxVersion: "8.4.1",
    hosts: [{ name, declared: true, online, cpu: online ? 0.2 : null, maxCpu: 8, memoryBytes: null, maxMemoryBytes: null, uptimeSeconds: null,
      concurrentOperations: null, endpoint }],
    guests, unmanagedCount: unmanaged.length, unmanagedGuests: unmanaged,
    trust: { endpoints: [endpoint], untrusted: [], trustedAt: null, trustedBy: null, managementChanged: false },
  };
}

const media = guest("home/pve01", "pve01", "media", 115, [
  service("home/pve01/media", "jellyfin", ["https://jellyfin.lab.test/", "https://media.lab.test/"]),
  service("home/pve01/media", "arcane", ["https://arcane.lab.test/"], [{ name: "arcane.lab.test", stage: "dns", url: "https://arcane.lab.test/" }]),
]);
const dns = { ...guest("home/pve01", "pve01", "dns", 121), links: [{ label: "Open DNS admin", url: "https://10.0.0.121:53443/" }] };
const data = guest("home/pve01", "pve01", "data", 111, [service("home/pve01/data", "postgres", ["tcp://10.0.0.111:5432"])]);
const nas = guest("home/korriban", "korriban", "nas", 200);

const inventory: Inventory = {
  revision: null,
  labs: [{
    id: "lab", address: "home", name: "Home", valid: true, issues: [],
    installations: [
      installation("pve01", "https://10.0.0.2:8006/", true, [media, dns, data], [haos]),
      installation("korriban", "https://10.0.0.3:8006/", false, [nas]),
    ],
  }],
};

function check(kind: string, installationAddress: string, host: string | null, resource: string | null, url: string, status: string, day: number): UptimeCheck {
  return {
    key: `${kind}|${resource ?? installationAddress}|${url}`, kind, installation: installationAddress, host, resource, url, status,
    detail: status === "down" ? "HTTP 502" : null, since: "2026-11-12T08:00:00Z", checkedAt: "2026-11-12T09:00:00Z", elapsedMs: 12, agent: "bb",
    uptime: { day, week: day, month: day }, beats: (status === "down" ? "d" : "u").repeat(96), latency: new Array(96).fill(12),
    daily: new Array(30).fill(day),
  };
}

const uptime = (checking = true): Uptime => ({
  checking,
  intervalSeconds: 60,
  generatedAt: "2026-11-12T09:00:00Z",
  checks: [
    check("proxmox-api", "home/pve01", "pve01", null, "https://10.0.0.2:8006/", "up", 100),
    check("proxmox-api", "home/korriban", "korriban", null, "https://10.0.0.3:8006/", "down", 0),
    check("guest-ssh", "home/pve01", "pve01", media.address, "ssh://10.0.0.115:22", "up", 100),
    check("guest-ssh", "home/korriban", "korriban", nas.address, "ssh://10.0.0.200:22", "down", 0),
    check("service-http", "home/pve01", "pve01", "home/pve01/media/jellyfin", "https://jellyfin.lab.test/", "down", 97.5),
    check("service-http", "home/pve01", "pve01", "home/pve01/media/jellyfin", "https://media.lab.test/", "up", 100),
    check("service-tcp", "home/pve01", "pve01", "home/pve01/data/postgres", "tcp://10.0.0.111:5432", "up", 100),
  ],
});

function show(route = "/inventory", checking = true) {
  mockApi({ "GET /api/inventory": () => inventory, "GET /api/uptime": () => uptime(checking) });
  renderAt(<InventoryPage />, { path: "/inventory", route });
}

const column = (name: string) => screen.getByRole("region", { name });

it("starts on the first node with a problem and opens Proxmox in that node's own tab", async () => {
  show();
  const nodes = await screen.findByRole("region", { name: "Nodes" });
  expect(within(nodes).getByRole("button", { name: /korriban/ })).toHaveAttribute("aria-current", "true");
  expect(within(nodes).getByRole("img", { name: "Down" })).toBeInTheDocument();
  const details = column("Details");
  expect(within(details).getByRole("heading", { name: "korriban" })).toBeInTheDocument();
  const proxmox = within(details).getByRole("link", { name: /Open Proxmox/ });
  expect(proxmox).toHaveAttribute("href", "https://10.0.0.3:8006/");
  expect(proxmox).toHaveAttribute("target", "proxmox-home-korriban-korriban");
  // noopener would make every click a new tab.
  expect(proxmox).not.toHaveAttribute("rel");
  expect(screen.getByRole("heading", { name: "Inventory" }).closest("header")).toHaveTextContent(/3 problems/);
});

it("shows a machine's HTTP check and history without SSH", async () => {
  mockApi({
    "GET /api/inventory": () => inventory,
    "GET /api/uptime": () => ({
      ...uptime(),
      checks: [check("guest-http", "home/pve01", "pve01", dns.address, "https://10.0.0.121:53443/", "up", 99.5)],
    }),
  });
  renderAt(<InventoryPage />, { path: "/inventory", route: "/inventory?node=home/pve01/pve01&machine=home/pve01/dns" });
  const details = await screen.findByRole("region", { name: "Details" });
  expect(await within(details).findByRole("heading", { name: "Uptime" })).toBeInTheDocument();
  expect(within(details).getByText("https://10.0.0.121:53443/")).toBeInTheDocument();
  expect(within(details).getAllByText("99.5%").length).toBeGreaterThan(0);
  expect(within(details).queryByText("No check")).not.toBeInTheDocument();
});

it("shows the services column only for a machine that has services", async () => {
  const user = userEvent.setup();
  show("/inventory?node=home/pve01/pve01");
  const machines = await screen.findByRole("region", { name: "Machines" });
  await user.click(within(machines).getByRole("button", { name: /dns/ }));
  expect(screen.queryByRole("region", { name: "Services" })).not.toBeInTheDocument();
  expect(within(column("Details")).getByRole("heading", { name: "dns" })).toBeInTheDocument();

  await user.click(within(machines).getByRole("button", { name: /media/ }));
  const services = column("Services");
  await user.click(within(services).getByRole("button", { name: /jellyfin/ }));
  const details = column("Details");
  expect(within(details).getByText("Degraded")).toBeInTheDocument();
  expect(within(details).getByRole("link", { name: "https://media.lab.test/" })).toHaveAttribute("target", "_blank");
  expect(within(details).getAllByText(/HTTP 502/).length).toBeGreaterThan(0);
});

it("shows the names a service's stages set, opens the first and offers it as a link", async () => {
  show("/inventory?node=home/pve01/pve01&machine=home/pve01/media&service=home/pve01/media/arcane");
  const details = await screen.findByRole("region", { name: "Details" });
  expect(within(details).getByRole("heading", { name: "arcane" })).toBeInTheDocument();
  expect(within(details).getByRole("link", { name: /^Open/ })).toHaveAttribute("href", "https://arcane.lab.test/");
  expect(within(details).getByRole("link", { name: "arcane.lab.test" })).toHaveAttribute("href", "https://arcane.lab.test/");
  expect(within(details).getByText(/set by stage/)).toHaveTextContent("set by stage dns");
  expect(within(details).queryByText(/No links/)).not.toBeInTheDocument();
});

it("checks a tcp link without offering to open it", async () => {
  show("/inventory?node=home/pve01/pve01&machine=home/pve01/data&service=home/pve01/data/postgres");
  const details = await screen.findByRole("region", { name: "Details" });
  expect(within(details).getByRole("heading", { name: "postgres" })).toBeInTheDocument();
  expect(within(details).queryByRole("link", { name: /^Open/ })).not.toBeInTheDocument();
  expect(within(details).queryByRole("link", { name: /tcp:/ })).not.toBeInTheDocument();
  expect(within(details).getAllByText("tcp://10.0.0.111:5432").length).toBeGreaterThan(0);
  expect(within(details).getByText("Up")).toBeInTheDocument();
});

it("opens a machine in Proxmox in the same tab as its node", async () => {
  show("/inventory?node=home/pve01/pve01&machine=home/pve01/media");
  const details = await screen.findByRole("region", { name: "Details" });
  const proxmox = within(details).getByRole("link", { name: /Open in Proxmox/ });
  expect(proxmox).toHaveAttribute("href", "https://10.0.0.2:8006/#v1:0:=qemu%2F115:4:::::::");
  expect(proxmox).toHaveAttribute("target", "proxmox-home-pve01-pve01");
});

it("opens a machine's own links beside Proxmox, in a new tab", async () => {
  show("/inventory?node=home/pve01/pve01&machine=home/pve01/dns");
  const details = await screen.findByRole("region", { name: "Details" });
  expect(within(details).getByRole("link", { name: /Open in Proxmox/ })).toBeInTheDocument();
  const admin = within(details).getByRole("link", { name: /Open DNS admin/ });
  expect(admin).toHaveAttribute("href", "https://10.0.0.121:53443/");
  expect(admin).toHaveAttribute("target", "_blank");
  expect(admin).toHaveAttribute("rel", "noreferrer");
});

it("shows no other links for a machine without them", async () => {
  show("/inventory?node=home/pve01/pve01&machine=home/pve01/media");
  const details = await screen.findByRole("region", { name: "Details" });
  const header = within(details).getByRole("heading", { name: "media" }).closest("header")!;
  expect(within(header).getAllByRole("link").map((l) => l.textContent?.trim())).toEqual(["Open in Proxmox", "Machine page"]);
});

it("keeps unmanaged guests folded until asked", async () => {
  const user = userEvent.setup();
  show("/inventory?node=home/pve01/pve01");
  const machines = await screen.findByRole("region", { name: "Machines" });
  expect(within(machines).getByRole("button", { name: /haos/ })).not.toBeVisible();
  await user.click(within(machines).getByText("Unmanaged"));
  await user.click(within(machines).getByRole("button", { name: /haos/ }));
  expect(within(column("Details")).getByText(/never touches it/)).toBeInTheDocument();
});

it("filters by text across nodes, machines, services and links, and by problems", async () => {
  const user = userEvent.setup();
  show("/inventory");
  await user.type(await screen.findByRole("searchbox", { name: /Filter nodes/ }), "media.lab");
  const nodes = column("Nodes");
  expect(within(nodes).getAllByRole("button")).toHaveLength(1);
  expect(within(column("Machines")).getAllByRole("button", { name: /media|dns/ }).map((b) => b.textContent)).toEqual([expect.stringContaining("media")]);

  await user.clear(screen.getByRole("searchbox", { name: /Filter nodes/ }));
  await user.type(screen.getByRole("searchbox", { name: /Filter nodes/ }), "nothing like this");
  expect(await screen.findByText("Nothing matches these filters")).toBeInTheDocument();
});

it("keeps only the machines in the statuses the address names, and shows all again when asked", async () => {
  const user = userEvent.setup();
  const failing: Inventory = {
    ...inventory,
    labs: [{
      ...inventory.labs[0],
      installations: [
        installation("pve01", "https://10.0.0.2:8006/", true, [media, { ...dns, status: "failed" }], [haos]),
        installation("korriban", "https://10.0.0.3:8006/", false, [nas]),
      ],
    }],
  };
  mockApi({ "GET /api/inventory": () => failing, "GET /api/uptime": () => uptime() });
  renderAt(<InventoryPage />, { path: "/inventory", route: "/inventory?status=failed,uncertain" });
  const nodes = await screen.findByRole("region", { name: "Nodes" });
  expect(within(nodes).getAllByRole("button").map((b) => b.textContent)).toEqual([expect.stringContaining("pve01")]);
  expect(within(column("Machines")).getAllByRole("button", { name: /media|dns|haos/ }).map((b) => b.textContent)).toEqual([expect.stringContaining("dns")]);
  expect(screen.queryByText(/Unmanaged/)).not.toBeInTheDocument();

  await user.click(screen.getByRole("link", { name: "Show all" }));
  expect(within(column("Nodes")).getAllByRole("button")).toHaveLength(2);
});

it("names the list a narrow page shows, and its path leads back up", async () => {
  const user = userEvent.setup();
  show();
  const frame = () => column("Details").parentElement!;
  const path = () => screen.getByRole("navigation", { name: "Path" });
  await screen.findByRole("region", { name: "Nodes" });
  // Nothing chosen yet: the nodes, though the details already show the first one with a problem.
  expect(frame()).toHaveAttribute("data-level", "nodes");
  expect(path()).toHaveTextContent(/^Nodes$/);

  await user.click(within(column("Nodes")).getByRole("button", { name: /pve01/ }));
  expect(frame()).toHaveAttribute("data-level", "machines");
  // No machine is chosen, so the first is the one the Tab key reaches.
  expect(within(column("Machines")).getByRole("button", { name: /media/ })).toHaveAttribute("tabindex", "0");

  // A machine without services stays in the list of machines; one with services opens them.
  await user.click(within(column("Machines")).getByRole("button", { name: /dns/ }));
  expect(frame()).toHaveAttribute("data-level", "machines");
  await user.click(within(column("Machines")).getByRole("button", { name: /media/ }));
  expect(frame()).toHaveAttribute("data-level", "services");
  await user.click(within(column("Services")).getByRole("button", { name: /jellyfin/ }));
  expect(path()).toHaveTextContent("Nodespve01mediajellyfin");

  await user.click(within(path()).getByRole("button", { name: "pve01" }));
  expect(frame()).toHaveAttribute("data-level", "machines");
  expect(within(column("Details")).getByRole("heading", { name: "pve01" })).toBeInTheDocument();
  // Back at the nodes, the one it came from stays chosen.
  await user.click(within(path()).getByRole("button", { name: "Nodes" }));
  expect(frame()).toHaveAttribute("data-level", "nodes");
  expect(path()).toHaveTextContent(/^Nodes$/);
  expect(within(column("Details")).getByRole("heading", { name: "pve01" })).toBeInTheDocument();
  await user.click(within(column("Nodes")).getByRole("button", { name: /pve01/ }));
  expect(frame()).toHaveAttribute("data-level", "machines");
});

const run = (number: number, status: string, detail: string | null): RunSummary => ({
  id: `run-${number}`, number, operation: "configure", resourceId: "guest-dns", resourceKind: "guest", address: "home/pve01/dns", status, detail,
  reason: "manual", commit: null, createdAt: "2026-11-12T08:30:00Z", startedAt: "2026-11-12T08:30:00Z",
  finishedAt: status === "failed" ? "2026-11-12T08:40:00Z" : null, currentStep: null, waiting: null, steps: [], canCancel: false,
});

/** pve01's dns failed its last run and data waits for approval; korriban's node is down, as is the nas under it. */
function showTrouble(route = "/inventory") {
  const failed = run(491, "failed", "The playbook failed at Start the broker.");
  const waiting = run(493, "awaiting-approval", "Approval is manual.");
  const trouble: Inventory = {
    ...inventory,
    labs: [{
      ...inventory.labs[0],
      installations: [
        installation("pve01", "https://10.0.0.2:8006/", true, [
          media,
          { ...dns, status: "failed", statusDetail: "Run #491 failed.", lastRun: failed },
          { ...data, status: "awaiting-approval", statusDetail: "Run #493 waits for a decision.", activeRun: waiting },
        ], [haos]),
        installation("korriban", "https://10.0.0.3:8006/", false, [nas]),
      ],
    }],
  };
  mockApi({ "GET /api/inventory": () => trouble, "GET /api/uptime": () => uptime() });
  renderAt(<InventoryPage />, { path: "/inventory", route });
}

it("lists what needs attention, worst first, with one way to deal with each", async () => {
  showTrouble("/inventory?node=home/pve01/pve01");
  const strip = await screen.findByRole("region", { name: "Needs attention" });
  expect(strip).toHaveTextContent("4 problems · 1 waiting for you");
  const rows = within(strip).getAllByRole("listitem");
  expect(rows.map((r) => r.querySelector("strong")?.textContent)).toEqual(["dns", "korriban", "nas", "jellyfin", "data"]);
  expect(rows[2]).toHaveTextContent(/^korriban.*nas/);
  expect(within(rows[1]).getByRole("img", { name: "Down" })).toBeInTheDocument();
  expect(rows[1]).toHaveTextContent("Down · https://10.0.0.3:8006/ · HTTP 502");

  // A failed run opens the run; one waiting for approval is reviewed there.
  expect(within(rows[0]).getByRole("img", { name: "Failed" })).toBeInTheDocument();
  expect(rows[0]).toHaveTextContent("Run #491 failed · The playbook failed at Start the broker.");
  expect(within(rows[0]).getByRole("link", { name: "Open run" })).toHaveAttribute("href", "/runs/run-491");
  expect(within(rows[3]).getByRole("img", { name: "Degraded" })).toBeInTheDocument();
  expect(rows[3]).toHaveTextContent("1 of 2 checks down: https://jellyfin.lab.test/ · HTTP 502");
  const review = within(rows[4]).getByRole("link", { name: "Review" });
  expect(review).toHaveAttribute("href", "/runs/run-493");
  expect(review).toHaveClass("button--primary");

  // A check that is down opens the item in the columns, and the strip marks the one chosen.
  const user = userEvent.setup();
  await user.click(within(rows[3]).getByRole("link", { name: "Open" }));
  expect(within(column("Details")).getByRole("heading", { name: "jellyfin" })).toBeInTheDocument();
  expect(within(column("Services")).getByRole("button", { name: /jellyfin/ })).toHaveAttribute("aria-current", "true");
  expect(within(screen.getByRole("region", { name: "Needs attention" })).getAllByRole("listitem")[3]).toHaveAttribute("aria-current", "true");
});

it("rolls what is wrong up to the node, in place of its own uptime", async () => {
  showTrouble("/inventory?node=home/pve01/pve01");
  const nodes = await screen.findByRole("region", { name: "Nodes" });
  const pve01 = within(nodes).getByRole("button", { name: /pve01/ });
  // Its Proxmox API answers, but a machine failed under it.
  expect(within(pve01).getByRole("img", { name: "Problem below" })).toBeInTheDocument();
  expect(pve01).toHaveTextContent("1 problem, 1 degraded below");
  expect(pve01).toHaveTextContent("1 waiting for you below");
  expect(within(pve01).getByRole("img", { name: "Something below is wrong" })).toBeInTheDocument();
  expect(pve01).not.toHaveTextContent("100%");

  // Problems first, then degraded, then waiting, then the rest.
  const machines = within(column("Machines")).getAllByRole("button", { name: /media|dns|data/ });
  expect(machines.map((b) => b.textContent)).toEqual([
    expect.stringContaining("dns"), expect.stringContaining("media"), expect.stringContaining("data"),
  ]);
  // media's own SSH check is up, but jellyfin is degraded: no 100% beside it.
  expect(within(machines[1]).getByRole("img", { name: "Degraded below" })).toBeInTheDocument();
  expect(machines[1]).not.toHaveTextContent("100%");
});

it("says why a machine is red, and keeps it under Problems", async () => {
  showTrouble("/inventory?show=problems&node=home/pve01/pve01&machine=home/pve01/dns");
  const details = await screen.findByRole("region", { name: "Details" });
  expect(within(details).getByText("Why it is red")).toBeInTheDocument();
  expect(within(details).getByRole("link", { name: "#491 Failed" })).toHaveAttribute("href", "/runs/run-491");
  expect(within(details).getByText("The playbook failed at Start the broker.")).toBeInTheDocument();
  // The filter keeps what is wrong by its deploy status too; waiting is not a problem.
  const machines = within(column("Machines")).getAllByRole("button");
  expect(machines.map((b) => b.textContent)).toEqual([expect.stringContaining("dns"), expect.stringContaining("media")]);
});

it("says when no agent checks uptime", async () => {
  show("/inventory", false);
  expect(await screen.findByText("Nothing checks uptime right now")).toBeInTheDocument();
});

it("offers Detach instead in Inventory details for a missing service", async () => {
  const user = userEvent.setup();
  const missing: ServiceSummary = {
    ...service("home/pve01/media", "nod", []),
    status: "missing",
    statusDetail: "The folder was deleted.",
  };
  const inv: Inventory = {
    revision: null,
    labs: [{
      id: "lab", address: "home", name: "Home", valid: true, issues: [],
      installations: [installation("pve01", "https://10.0.0.2:8006/", true, [guest("home/pve01", "pve01", "media", 115, [missing])])],
    }],
  };
  const { requests } = mockApi({
    "GET /api/inventory": () => inv,
    "GET /api/uptime": () => ({ checking: true, checks: [] }),
    "POST /api/services/svc-nod/detach": () => new Response(null, { status: 204 }),
  });
  renderAt(<InventoryPage />, { path: "/inventory", route: "/inventory?node=home/pve01/pve01&machine=home/pve01/media&service=home/pve01/media/nod" });
  const details = await screen.findByRole("region", { name: "Details" });
  await user.click(within(details).getByRole("button", { name: "Detach instead" }));
  const dialog = await screen.findByRole("dialog", { name: "Detach home/pve01/media/nod?" });
  await user.type(within(dialog).getByLabelText("Type home/pve01/media/nod to confirm"), "home/pve01/media/nod");
  await user.click(within(dialog).getByRole("button", { name: "Detach, keep on guest" }));
  await waitFor(() => expect(requests.some((r) => r.path === "/api/services/svc-nod/detach")).toBe(true));
});

it("offers Detach instead in Inventory details while a service removal run awaits approval", async () => {
  const retiring: ServiceSummary = {
    ...service("home/pve01/media", "nod", []),
    status: "awaiting-approval",
    activeRun: {
      id: "run-retire", number: 52, operation: "retire", status: "awaiting-approval", reason: "revision",
      resourceId: "svc-nod", resourceKind: "service", address: "home/pve01/media/nod", commit: null, action: null,
      detail: "Destructive is manual.", waiting: null, currentStep: "approval", createdAt: "2026-11-10T10:00:00Z",
      startedAt: "2026-11-10T10:00:01Z", finishedAt: null, steps: [], canCancel: true,
    },
  };
  const inv: Inventory = {
    revision: null,
    labs: [{
      id: "lab", address: "home", name: "Home", valid: true, issues: [],
      installations: [installation("pve01", "https://10.0.0.2:8006/", true, [guest("home/pve01", "pve01", "media", 115, [retiring])])],
    }],
  };
  mockApi({
    "GET /api/inventory": () => inv,
    "GET /api/uptime": () => ({ checking: true, checks: [] }),
  });
  renderAt(<InventoryPage />, { path: "/inventory", route: "/inventory?node=home/pve01/pve01&machine=home/pve01/media&service=home/pve01/media/nod" });
  const details = await screen.findByRole("region", { name: "Details" });
  expect(within(details).getByRole("button", { name: "Detach instead" })).toBeInTheDocument();
});
