import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuestSummary, Inventory, RunSummary, ServiceSummary, Uptime, Variables } from "../api/types";
import { SyncProvider } from "../components/topbar/SyncControl";
import { PINS_KEY } from "../lib/pins";
import { PREFS_KEY } from "../lib/viewPrefs";
import { renderApp } from "../test/app";
import { mockApi, renderAt } from "../test/utils";
import { HomePage } from "./HomePage";
import { LAB_VIEW_KEY } from "./home/model";

const gib = 1024 ** 3;
const at = new Date(Date.now() - 3_600_000).toISOString();

const run = (number: number, extra: Partial<RunSummary> = {}): RunSummary => ({
  id: `run-${number}`, number, operation: "pipeline", resourceId: "svc-app", resourceKind: "service", address: "home/pve01/web/app",
  status: "awaiting-approval", detail: null, reason: "revision", commit: null, createdAt: at, startedAt: at, finishedAt: null, currentStep: null,
  waiting: null, steps: [{ id: `step-${number}`, name: "approval", kind: "approval", status: "awaiting-approval", counts: null, planSha256: "sha" }],
  canCancel: false, ...extra,
});

const service = (name: string, links: string[], extra: Partial<ServiceSummary> = {}): ServiceSummary => ({
  id: `svc-${name}`, address: "", name, status: "in-sync", statusDetail: null, valid: true, activeRun: null, lastRun: null, workflow: null,
  group: null, links, names: [], icon: null, ...extra,
});

const machine = (node: string, name: string, services: ServiceSummary[], extra: Partial<GuestSummary> = {}): GuestSummary => ({
  id: `guest-${name}`, address: `home/${node}/${name}`, name, host: node, vmid: 100, lifecycle: "active", status: "in-sync", statusDetail: null,
  valid: true, activeRun: null, lastRun: null, workflow: null, type: "vm", accessAddress: null, links: [],
  observed: { vmid: 100, name, host: node, status: "running", template: false, tags: [], maxCpu: 2, maxMemoryBytes: 4 * gib, uptimeSeconds: null, managedBy: null, managedById: null, kind: "qemu" },
  services: services.map((s) => ({ ...s, address: `home/${node}/${name}/${s.name}` })),
  ...extra,
});

function node(name: string, guests: GuestSummary[], online = true) {
  return {
    id: `inst-${name}`, address: `home/${name}`, name, type: "standalone", endpoint: null, valid: true, managed: true, issueCount: 0, observedAt: null,
    observeError: online ? null : "no route to host", observeErrorAt: null, observeBlockReason: null, observing: false, observeWaiting: null,
    proxmoxVersion: null, unmanagedCount: 0, unmanagedGuests: [], guests,
    hosts: [{
      name, declared: true, online, cpu: online ? 0.31 : null, maxCpu: 16, memoryBytes: online ? 41.2 * gib : null, maxMemoryBytes: 64 * gib,
      uptimeSeconds: null, concurrentOperations: null, endpoint: null, wakeOnLanMac: "aa:bb:cc:dd:ee:ff",
    }],
    trust: { endpoints: [], untrusted: [], trustedAt: null, trustedBy: null, managementChanged: false },
  };
}

const lab = (installations: ReturnType<typeof node>[]): Inventory => ({
  revision: null,
  labs: [{ id: "lab", address: "home", name: "Home", valid: true, issues: [], installations }],
});

/** A calm lab: two nodes up, services on two domains, one without a link. */
const calm = () =>
  lab([
    node("pve01", [
      machine("pve01", "web", [
        service("traefik", ["https://traefik.home.example.org/"]),
        service("vault", ["https://vault.home.example.org/"]),
        service("postgres", []),
      ]),
    ]),
    node("pve02", [machine("pve02", "dns", [service("technitium", ["https://dns.ops.example.org/"])])]),
  ]);

/** A bad day: the second node offline, a failed deploy. */
const bad = () =>
  lab([
    node("pve01", [
      machine("pve01", "web", [
        service("traefik", ["https://traefik.home.example.org/"]),
        service("jellyfin", ["https://jellyfin.home.example.org/"], { status: "failed", lastRun: run(51, { status: "failed", resourceId: "svc-jellyfin", steps: [] }) }),
      ]),
    ]),
    node("pve02", [machine("pve02", "dns", [service("technitium", [])])], false),
  ]);

const noKeys: Variables = { entries: [], missing: [], system: [] };
const keys: Variables = {
  entries: [{
    key: "home/pve01/web/vault/admin_password", visibility: "secret", description: null, version: 1, updatedAt: at, value: null,
    usedBy: ["home/pve01/web/vault"], latestVersion: 1, revoked: false, lines: 1, newerVersion: null, purgeExcluded: false, mustBePlain: false,
  }],
  missing: [],
  system: [],
};

interface Setup {
  inventory?: Inventory;
  waiting?: RunSummary[];
  variables?: Variables;
  uptime?: Uptime;
}

function handlers({ inventory = calm(), waiting = [], variables = noKeys, uptime = { checking: true, intervalSeconds: 60, generatedAt: at, checks: [] } }: Setup) {
  const status = (search: string) => new URLSearchParams(search).get("status");
  return {
    "GET /api/inventory": () => inventory,
    "GET /api/uptime": () => uptime,
    "GET /api/agents": () => [],
    "GET /api/variables": () => variables,
    "GET /api/repository": () => ({ url: "https://git.example.org/lab.git", lastFetchError: null, sync: null }),
    "GET /api/runs": (r: { search: string }) => (status(r.search) === "awaiting-approval" ? waiting : []),
  };
}

/** Home inside the shell's sync state, which Down's Sync again action reads. */
const home = (
  <SyncProvider>
    <HomePage />
  </SyncProvider>
);

function show(setup: Setup = {}, route = "/") {
  const api = mockApi(handlers(setup));
  renderAt(home, { path: "/", route });
  return api;
}

const lab$ = () => screen.findByRole("region", { name: "Lab" });

describe("Home", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("on a calm day says everything is up, with no Waiting or Down section, and shows the nodes and the launcher", async () => {
    show();
    await lab$();
    await waitFor(() => expect(screen.getByText("Everything is up")).toBeInTheDocument());
    expect(screen.queryByRole("region", { name: /waiting for you/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Down now" })).toBeNull();
    const nodes = screen.getByRole("list", { name: "Nodes" });
    expect(within(nodes).getByRole("link", { name: "pve01" })).toHaveAttribute("href", "/nodes?peek=inst-pve01");
    expect(within(nodes).getByRole("meter", { name: "CPU on pve01" })).toHaveAttribute("aria-valuenow", "31");
    expect(within(nodes).getByRole("meter", { name: "Mem on pve01" })).toHaveAttribute("aria-valuetext", "41.2 of 64 GiB");
  });

  it("never says everything is up while nothing checks uptime: Down now says so and leads to Agents", async () => {
    show({ uptime: { checking: false, intervalSeconds: 60, generatedAt: at, checks: [] } });
    const down = await screen.findByRole("region", { name: "Down now" });
    expect(within(down).getByText("Not checked")).toBeInTheDocument();
    expect(within(down).getByRole("link", { name: "Agents Uptime" })).toHaveAttribute("href", "/system/agents");
    expect(screen.queryByText("Everything is up")).toBeNull();
  });

  it("on a bad day shows the waiting runs in the yellow block and the Down queue, each with its one action", async () => {
    show({ inventory: bad(), waiting: [run(218), run(217, { operation: "provision" })] });
    const waiting = await screen.findByRole("region", { name: "2 waiting for you" });
    const first = within(waiting).getAllByRole("listitem")[0];
    expect(within(first).getAllByRole("button").map((b) => b.textContent)).toEqual(["Reject", "Approve"]);
    expect(within(first).getAllByRole("link").map((l) => l.textContent)).toContain("Review");
    const down = await screen.findByRole("region", { name: "Down now" });
    expect(within(down).getByRole("link", { name: "History" })).toHaveAttribute("href", "/system/events");
    expect(within(down).getByRole("link", { name: "jellyfin" })).toBeInTheDocument();
    expect(within(down).getByRole("button", { name: "Wake pve02" })).toBeInTheDocument();
    expect(screen.queryByText("Everything is up")).toBeNull();
  });

  it("approves from the block through the same confirmation as the top bar", async () => {
    const user = userEvent.setup();
    show({ waiting: [run(218)] });
    const waiting = await screen.findByRole("region", { name: "1 waiting for you" });
    await user.click(within(waiting).getByRole("button", { name: /^Approve/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(/Approve/);
  });

  it("folds a long queue behind one line that unfolds it", async () => {
    const user = userEvent.setup();
    show({ waiting: [1, 2, 3, 4, 5].map((n) => run(n)) });
    const waiting = await screen.findByRole("region", { name: "5 waiting for you" });
    expect(within(waiting).getAllByRole("listitem")).toHaveLength(3);
    await user.click(within(waiting).getByRole("button", { name: "2 more waiting" }));
    expect(within(waiting).getAllByRole("listitem")).toHaveLength(5);
  });

  it("shows the pinned services first, with the link to open and the only credential to copy in one press", async () => {
    window.localStorage.setItem(PINS_KEY, JSON.stringify(["svc-vault"]));
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.stubGlobal("isSecureContext", true);
    mockApi({
      ...handlers({ variables: keys }),
      "POST /api/variables/reveal": () => ({ values: [{ key: "home/pve01/web/vault/admin_password", value: "s3cret" }] }),
    });
    renderAt(home, { path: "/", route: "/" });
    const pinned = await screen.findByRole("list", { name: "Pinned" });
    expect(within(pinned).getByRole("link", { name: "vault" })).toHaveAttribute("href", "/services?peek=svc-vault");
    expect(within(pinned).getByRole("link", { name: "Open vault.home.example.org" })).toHaveAttribute("href", "https://vault.home.example.org/");
    await user.click(await within(pinned).findByRole("button", { name: "Copy the admin password of vault" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("s3cret"));
    // A pinned service is not shown twice.
    expect(screen.getAllByRole("link", { name: "vault" })).toHaveLength(1);
  });

  it("groups the launcher by domain and tucks fine services without a link behind one line", async () => {
    const user = userEvent.setup();
    show();
    await lab$();
    const groups = await screen.findAllByRole("heading", { level: 3 });
    expect(groups.map((h) => h.textContent)).toEqual(["home.example.org", "ops.example.org"]);
    expect(within(screen.getByRole("list", { name: "home.example.org" })).getAllByRole("listitem").map((li) => within(li).getAllByRole("link")[0].textContent)).toEqual(["traefik", "vault"]);
    expect(screen.queryByRole("link", { name: "postgres" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "1 more without a link" }));
    expect(screen.getByRole("list", { name: "No link" })).toHaveTextContent("postgres");
  });

  it("shows services without a link at once in Advanced, and a not-fine service's state in words", async () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "advanced" }));
    show({ inventory: bad() });
    await lab$();
    expect(await screen.findByRole("list", { name: "No link" })).toHaveTextContent("technitium");
    const tile = within(screen.getByRole("list", { name: "home.example.org" })).getByRole("link", { name: "jellyfin" }).closest("li")!;
    expect(tile).toHaveTextContent("Failed");
  });

  it("shows an offline node with Wake instead of its meters", async () => {
    show({ inventory: bad() });
    const nodes = await screen.findByRole("list", { name: "Nodes" });
    const pve02 = within(nodes).getByRole("link", { name: "pve02" }).closest("li")!;
    expect(pve02).toHaveTextContent("Offline");
    expect(within(pve02).getByRole("button", { name: "Wake pve02" })).toBeInTheDocument();
    expect(within(pve02).queryByRole("meter")).toBeNull();
  });

  it("draws the map: a named region per node, its machines and their named services, each opening its panel", async () => {
    show({ inventory: bad() }, "/?lab=map");
    const pve01 = await screen.findByRole("region", { name: "pve01" });
    expect(within(pve01).getByRole("link", { name: "pve01" })).toHaveAttribute("href", "/nodes?peek=inst-pve01");
    expect(within(pve01).getByRole("link", { name: "web" })).toHaveAttribute("href", "/machines?peek=guest-web");
    const services = within(pve01).getByRole("list", { name: "Services on web" });
    expect(within(services).getByRole("link", { name: "traefik" })).toHaveAttribute("href", "/services?peek=svc-traefik");
    // A healthy thing carries no mark; the failed one says so.
    expect(within(services).getByRole("link", { name: "jellyfin Failed" })).toHaveAttribute("href", "/services?peek=svc-jellyfin");
    const pve02 = screen.getByRole("region", { name: "pve02" });
    expect(pve02).toHaveTextContent("Offline");
    expect(within(pve02).getByRole("button", { name: "Wake pve02" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Nodes" })).toBeNull();
  });

  it("wraps six nodes to rows of three columns on the map", async () => {
    const six = lab(["a", "b", "c", "d", "e", "f"].map((n) => node(n, [machine(n, `${n}-01`, [])])));
    show({ inventory: six }, "/?lab=map");
    await screen.findByRole("region", { name: "f" });
    const map = screen.getByRole("region", { name: "a" }).parentElement!;
    expect(map.style.getPropertyValue("--n")).toBe("3");
    expect(screen.getAllByRole("link", { name: /-01$/ })).toHaveLength(6);
  });

  it("switches between Services and Map with a real control, remembered in this browser", async () => {
    const user = userEvent.setup();
    show();
    await lab$();
    const switcher = screen.getByRole("group", { name: "Show the lab as" });
    expect(within(switcher).getByRole("button", { name: "Services" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(switcher).getByRole("button", { name: "Map" }));
    expect(within(switcher).getByRole("button", { name: "Map" })).toHaveAttribute("aria-pressed", "true");
    expect(window.localStorage.getItem(LAB_VIEW_KEY)).toBe("map");
    expect(await screen.findByRole("region", { name: "pve01" })).toBeInTheDocument();
  });

  it("opens in the remembered view, and the address wins over it", async () => {
    window.localStorage.setItem(LAB_VIEW_KEY, "map");
    show({}, "/?lab=services");
    await lab$();
    expect(screen.getByRole("button", { name: "Services" })).toHaveAttribute("aria-pressed", "true");
  });

  it("opens in the map when this browser last chose it", async () => {
    window.localStorage.setItem(LAB_VIEW_KEY, "map");
    show();
    expect(await screen.findByRole("region", { name: "pve01" })).toBeInTheDocument();
  });
});

describe("Home in the shell", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("makes the top bar's Waiting and Down go to Home's sections instead of opening a popover", async () => {
    const user = userEvent.setup();
    mockApi({
      ...handlers({ inventory: bad(), waiting: [run(218)] }),
      "GET /api/auth/state": () => ({ setupRequired: false, authenticated: true, username: "ops" }),
      "GET /api/notifications": () => ({ items: [], nextBefore: null }),
    });
    renderApp("/");
    const waiting = await screen.findByRole("region", { name: "1 waiting for you" });
    const pill = await screen.findByRole("button", { name: "Waiting for you: 1" });
    await user.click(pill);
    expect(waiting).toHaveFocus();
    expect(pill).toHaveAttribute("aria-expanded", "false");
    const down = await screen.findByRole("region", { name: "Down now" });
    await user.click(screen.getByRole("button", { name: /^Down now: / }));
    expect(down).toHaveFocus();
  });

  it("unfolds a folded section the top bar goes to, and has All up go to its line while runs wait", async () => {
    const user = userEvent.setup();
    mockApi({
      ...handlers({ waiting: [1, 2, 3, 4, 5].map((n) => run(n)) }),
      "GET /api/auth/state": () => ({ setupRequired: false, authenticated: true, username: "ops" }),
      "GET /api/notifications": () => ({ items: [], nextBefore: null }),
    });
    renderApp("/");
    const waiting = await screen.findByRole("region", { name: "5 waiting for you" });
    expect(within(waiting).getAllByRole("listitem")).toHaveLength(3);
    await user.click(await screen.findByRole("button", { name: "Waiting for you: 5" }));
    expect(waiting).toHaveFocus();
    expect(within(waiting).getAllByRole("listitem")).toHaveLength(5);

    // Nothing is down, but runs wait: the calm line is still there for All up to go to.
    const allUp = await screen.findByRole("button", { name: "Down now: all up" });
    await user.click(allUp);
    expect(screen.getByText("Everything is up").closest(".calmline")).toHaveFocus();
    expect(allUp).toHaveAttribute("aria-expanded", "false");
  });
});
