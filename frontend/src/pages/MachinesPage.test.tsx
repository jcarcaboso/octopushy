import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuestDetail, GuestSummary, Inventory, ObservedGuest, RunSummary } from "../api/types";
import { PREFS_KEY } from "../lib/viewPrefs";
import { guest, inventoryOf, service } from "../test/inventory";
import { mockApi, renderAt } from "../test/utils";
import { MachinesPage } from "./MachinesPage";

const failedRun: RunSummary = {
  id: "run-44", number: 44, operation: "provision", resourceId: "guest-media", resourceKind: "guest", address: "home/pve01/media",
  status: "failed", detail: "Storage local-lvm is full.", reason: "revision", commit: null, createdAt: "2026-11-12T08:00:00Z",
  startedAt: "2026-11-12T08:00:00Z", finishedAt: "2026-11-12T08:02:00Z", currentStep: null, waiting: null, steps: [], canCancel: false,
};

const observed = (name: string, extra: Partial<ObservedGuest> = {}): ObservedGuest => ({
  vmid: 100, name, host: "pve01", status: "running", template: false, tags: [], maxCpu: 2, maxMemoryBytes: 4 * 1024 ** 3, uptimeSeconds: 60,
  managedBy: null, managedById: null, kind: "qemu", ...extra,
});
const on = (g: GuestSummary, extra: Partial<GuestSummary> = {}): GuestSummary => ({ ...g, observed: observed(g.name), accessAddress: "10.0.0.5", ...extra });

const media = on(guest("media", [service("jellyfin", [], { status: "failed" })]), { status: "failed", lastRun: failedRun, workflow: { reference: "proxmox-vm@1", resolved: "proxmox-vm@1.3" } });
const web = on(guest("web", [service("app", []), service("traefik", [])]), { type: "container", vmid: 120, observed: observed("web", { kind: "lxc", vmid: 120 }) });
const nas = on({ ...guest("nas", [service("files", [])]), host: "korriban" });

/** pve01 with media and web, and korriban, offline, with nas; pve01 also lists a VM no definition manages. */
function lab(): Inventory {
  const inventory = inventoryOf([media, web]);
  const first = inventory.labs[0].installations[0];
  first.unmanagedGuests = [observed("haos", { vmid: 101 })];
  // pve01's endpoint is trusted, so its Proxmox opens in the node's named tab.
  first.trust = { endpoints: ["https://10.0.0.2:8006/"], untrusted: [], trustedAt: "2026-11-01T00:00:00Z", trustedBy: "ops", managementChanged: false };
  first.unmanagedCount = 1;
  inventory.labs[0].installations.push({
    ...first, id: "installation-korriban", address: "home/korriban", name: "korriban", endpoint: "https://10.0.0.3:8006/", guests: [nas], unmanagedGuests: [], unmanagedCount: 0,
    hosts: [{ name: "korriban", declared: true, online: false, cpu: null, maxCpu: null, memoryBytes: null, maxMemoryBytes: null, uptimeSeconds: null, concurrentOperations: null, endpoint: null }],
  });
  return inventory;
}

const detailOf = (g: GuestSummary, extra: Partial<GuestDetail> = {}) =>
  ({
    guest: g, definitionFile: null, definitionText: null, issues: [], policy: null, agentLabels: [], agentLabelsSetBy: null, binding: null,
    desiredCommit: null, checkedCommit: null, checkedAt: null, appliedCommit: null, appliedAt: null, verifiedAt: null, inSync: true, outputs: null,
    missingSince: null, retiredAt: null, runs: [], services: g.services, managedAccess: null, hostKey: null, attachable: false,
    configuration: {
      workflow: "machine-tools@1.4", inSync: true, appliedAction: null, appliedCommit: null, appliedAt: null, hasSnapshot: false, schedules: [], secrets: [], refused: null,
      actions: [
        { id: "setup", description: null, destructive: false, onChange: false },
        { id: "update-tools", description: null, destructive: false, onChange: false },
      ],
    },
    ...extra,
  }) as GuestDetail;

function Where() {
  const location = useLocation();
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>;
}
const where = () => screen.getByTestId("where").textContent;

function show(route = "/machines", extra: Parameters<typeof mockApi>[0] = {}) {
  const api = mockApi({
    "GET /api/inventory": () => lab(),
    "GET /api/uptime": () => ({ checks: [] }),
    "GET /api/guests/guest-media": () => detailOf(media, { runs: [failedRun] }),
    "GET /api/guests/guest-web": () => detailOf(web),
    "GET /api/guests/guest-nas": () => detailOf(nas),
    "GET /api/runs/run-44": () => new Response(null, { status: 404 }),
    ...extra,
  });
  renderAt(
    <>
      <MachinesPage />
      <Where />
    </>,
    { path: "*", route },
  );
  return api;
}

const names = () => screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("link")[0].textContent);
const table = () => screen.findByRole("table", { name: "Machines" });
const rowOf = (name: string) => screen.getByRole("link", { name }).closest<HTMLElement>("[role=row]")!;
const advanced = () => window.localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "advanced" }));

describe("Machines", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("lists every machine on every node worst first, with the cause in words, its node, size and services", async () => {
    show();
    await table();
    expect(screen.getByRole("heading", { name: "Machines" }).parentElement).toHaveTextContent("Machines3");
    expect(names()).toEqual(["media", "nas", "web"]);
    const row = rowOf("media");
    expect(row).toHaveTextContent("Provision #44 failed: Storage local-lvm is full.");
    expect(within(row).getByText("Failed")).toBeInTheDocument();
    expect(within(row).getByText("4 GiB", { exact: false })).toHaveTextContent("2 cores · 4 GiB");
    // One service, and the worst of them marked, with its name for a screen reader.
    expect(within(row).getByText("jellyfin: Failed")).toBeInTheDocument();
    expect(rowOf("nas")).toHaveTextContent("korriban is offline");
    expect(within(rowOf("nas")).getByText("Node offline")).toBeInTheDocument();
    expect(within(rowOf("web")).getByText("In sync")).toBeInTheDocument();
    expect(within(rowOf("web")).getByRole("img", { name: "Container" })).toBeInTheDocument();
    // The node opens its panel.
    expect(within(rowOf("nas")).getAllByRole("link", { name: "korriban" })[0]).toHaveAttribute("href", "/nodes?peek=installation-korriban");
    // The head opens the New machine dialog; it no longer leaves for another page.
    expect(screen.getByRole("button", { name: "New machine" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "New machine" })).toBeNull();
    // Simple: no technical columns, no unmanaged machine.
    expect(screen.queryByRole("columnheader", { name: /Address/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "haos" })).toBeNull();
  });

  it("filters to what needs attention and to one node, in the address", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(screen.getByRole("button", { name: /Needs attention/ }));
    expect(where()).toBe("/machines?show=attention");
    expect(names()).toEqual(["media", "nas"]);
    await user.click(screen.getByRole("button", { name: /^All/ }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Node" }), "korriban");
    expect(where()).toBe("/machines?node=korriban");
    expect(names()).toEqual(["nas"]);
    // The head counts every machine, whatever the filter.
    expect(screen.getByRole("heading", { name: "Machines" }).parentElement).toHaveTextContent("Machines3");
  });

  it("adds the technical columns, the kind filter and the unmanaged machines in Advanced", async () => {
    const user = userEvent.setup();
    advanced();
    show();
    await table();
    for (const head of ["VMID", "Address", "Workflow"]) expect(screen.getByRole("columnheader", { name: new RegExp(head) })).toBeInTheDocument();
    expect(within(rowOf("media")).getByText("proxmox-vm@1.3")).toBeInTheDocument();
    expect(names()).toEqual(["media", "nas", "web", "haos"]);
    expect(within(rowOf("haos")).getByText("Unmanaged")).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "container");
    expect(where()).toBe("/machines?kind=container");
    expect(names()).toEqual(["web"]);
  });

  it("ignores a kind filter left in the address in Simple", async () => {
    show("/machines?kind=container");
    await table();
    expect(screen.queryByRole("combobox", { name: "Kind" })).toBeNull();
    expect(names()).toEqual(["media", "nas", "web"]);
  });

  it("conceals a revealed secret again when the panel moves to another machine, by a click or by j and k", async () => {
    const user = userEvent.setup();
    const secret = (key: string, usedBy: string[]) => ({
      key, visibility: "secret", description: null, version: 1, updatedAt: "2026-11-01T00:00:00Z", value: null, usedBy, latestVersion: 1,
      revoked: false, lines: 1, newerVersion: null, purgeExcluded: false, mustBePlain: false,
    });
    show("/machines?peek=guest-web", {
      "GET /api/variables": () => ({
        entries: [secret("machines/web/root_password", ["home/pve01/web"]), secret("machines/shared/ssh_key", ["home/pve01/web", "home/pve01/media"])],
        missing: [], system: [],
      }),
      "POST /api/variables/reveal": ({ body }) => ({ values: (body as { keys: string[] }).keys.map((key) => ({ key, value: `clear-${key.split("/").at(-1)}` })) }),
    });
    const web = await screen.findByRole("region", { name: "web" });
    await user.click(await within(web).findByRole("button", { name: "Show Root password" }));
    await user.click(within(web).getByRole("button", { name: "Show SSH key" }));
    expect(await within(web).findByText("clear-root_password")).toBeInTheDocument();
    expect(within(web).getByText("clear-ssh_key")).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "media" }));
    const media = await screen.findByRole("region", { name: "media" });
    expect(await within(media).findByRole("button", { name: "Show SSH key" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/^clear-/)).toBeNull();

    // media, nas, web: j twice comes back to web.
    await user.keyboard("j");
    await user.keyboard("j");
    expect(where()).toBe("/machines?peek=guest-web");
    const again = await screen.findByRole("region", { name: "web" });
    expect(await within(again).findByRole("button", { name: "Show Root password" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/^clear-/)).toBeNull();
  });

  it("opens a failed machine's panel with why first, the run, its services and Escape back to the row", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(screen.getByRole("link", { name: "media" }));
    expect(where()).toBe("/machines?peek=guest-media");
    const panel = screen.getByRole("region", { name: "media" });
    const why = await within(panel).findByRole("region", { name: "Failed" });
    expect(why).toHaveTextContent("Storage local-lvm is full.");
    expect(within(why).getByRole("link", { name: "Open run" })).toHaveAttribute("href", "/runs/run-44");
    expect(within(panel).getByRole("link", { name: "pve01" })).toHaveAttribute("href", "/nodes?peek=installation-pve01");
    expect(within(within(panel).getByRole("list", { name: "Services on media" })).getByRole("link", { name: /jellyfin/ })).toHaveAttribute("href", "/services?peek=svc-jellyfin");
    expect(within(panel).getByRole("link", { name: "Open as a page" })).toHaveAttribute("href", "/machines/guest-media");
    await user.keyboard("{Escape}");
    expect(where()).toBe("/machines");
    expect(screen.getByRole("link", { name: "media" })).toHaveFocus();
  });

  it("offers a healthy machine's actions but setup in its panel, the rest in its menu, each naming what runs there", async () => {
    const user = userEvent.setup();
    show("/machines?peek=guest-web");
    const panel = await screen.findByRole("region", { name: "web" });
    expect(await within(panel).findByRole("button", { name: "update-tools" })).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "setup" })).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "More for web" }));
    expect(await screen.findByRole("menuitem", { name: "setup" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Plan" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open in Proxmox" })).toHaveAttribute("href", "https://10.0.0.2:8006/#v1:0:=lxc%2F120:4:::::::");
    // In its node's named tab, as Nodes opens it, and without noopener, which would open a new tab each time.
    expect(screen.getByRole("menuitem", { name: "Open in Proxmox" })).toHaveAttribute("target", "proxmox-home-pve01-pve01");
    expect(screen.getByRole("menuitem", { name: "Open in Proxmox" })).not.toHaveAttribute("rel");
    await user.keyboard("{Escape}");
    await user.click(within(panel).getByRole("button", { name: "update-tools" }));
    expect(within(screen.getByRole("dialog", { name: "Run update-tools on web?" })).getByRole("list", { name: "Services on web" })).toHaveTextContent("AappTtraefik");
  });

  it("says why on a machine whose node is offline, with the way to the node", async () => {
    show("/machines?peek=guest-nas");
    const panel = await screen.findByRole("region", { name: "nas" });
    const why = within(panel).getByRole("region", { name: "Node offline" });
    expect(why).toHaveTextContent("korriban is offline");
    expect(within(why).getByRole("link", { name: "Open korriban" })).toHaveAttribute("href", "/nodes?peek=installation-korriban");
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "update-tools" })).toBeNull());
  });

  it("opens an unmanaged machine's panel with what Proxmox says and the way to it there", async () => {
    advanced();
    show("/machines?peek=unmanaged:home/pve01:101");
    const panel = await screen.findByRole("region", { name: "haos" });
    expect(within(panel).getByRole("region", { name: "Unmanaged" })).toHaveTextContent("no definition manages it");
    expect(within(panel).getByRole("link", { name: "Open in Proxmox" })).toHaveAttribute("href", "https://10.0.0.2:8006/#v1:0:=qemu%2F101:4:::::::");
    expect(within(panel).getByRole("link", { name: "Open in Proxmox" })).toHaveAttribute("target", "proxmox-home-pve01-pve01");
    // It has no page of its own.
    expect(within(panel).queryByRole("link", { name: "Open as a page" })).toBeNull();
  });

  it("offers a row's actions, Change and its page from its menu", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(within(rowOf("web")).getByRole("button", { name: "More for web" }));
    expect(await screen.findByRole("menuitem", { name: "update-tools" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "setup" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Change" })).toHaveAttribute("href", "/machines/guest-web/change");
    expect(screen.getByRole("menuitem", { name: "Open as a page" })).toHaveAttribute("href", "/machines/guest-web");
  });
});
