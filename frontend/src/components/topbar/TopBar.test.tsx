import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Agent, GuestSummary, Inventory, Repository, RunDetail, RunSummary, ServiceSummary } from "../../api/types";
import { keys } from "../../api/queries";
import { mockApi, problem, renderAt, type RecordedRequest } from "../../test/utils";
import { Layout } from "../Layout";

const at = new Date(Date.now() - 42_000).toISOString();

const run = (number: number, status: string, extra: Partial<RunSummary> = {}): RunSummary => ({
  id: `run-${number}`, number, operation: "pipeline", resourceId: "svc-fleet", resourceKind: "service", address: "home/pve01/apps/fleet", status,
  detail: null, reason: "revision", commit: "4eb842a0c0ffee", createdAt: at, startedAt: at, finishedAt: null, currentStep: null, waiting: null,
  steps: status === "awaiting-approval" ? [{ id: `step-${number}`, name: "approval", kind: "approval", status, counts: null, planSha256: "sha" }] : [],
  canCancel: false, ...extra,
});

const service = (name: string, extra: Partial<ServiceSummary> = {}): ServiceSummary => ({
  id: `svc-${name}`, address: `home/pve01/apps/${name}`, name, status: "in-sync", statusDetail: null, valid: true, activeRun: null, lastRun: null,
  workflow: null, group: null, links: [], names: [], icon: null, ...extra,
});

const machine = (name: string, node: string, services: ServiceSummary[]): GuestSummary => ({
  id: `guest-${name}`, address: `home/${node}/${name}`, name, host: node, vmid: 1, lifecycle: "active", status: "in-sync", statusDetail: null,
  valid: true, activeRun: null, lastRun: null, workflow: null, type: "vm", accessAddress: null, links: [],
  observed: { vmid: 1, name, host: node, status: "running", template: false, tags: [], maxCpu: 1, maxMemoryBytes: null, uptimeSeconds: null, managedBy: null, managedById: null, kind: "qemu" },
  services: services.map((s) => ({ ...s, address: `home/${node}/${name}/${s.name}` })),
});

function inventory(bad: boolean): Inventory {
  const installation = (name: string, online: boolean, guests: GuestSummary[]) => ({
    id: name, address: `home/${name}`, name, type: "standalone", endpoint: null, valid: true, managed: true, issueCount: 0, observedAt: null,
    observeError: online ? null : "no route to host", observeErrorAt: null, observeBlockReason: null, observing: false, observeWaiting: null,
    proxmoxVersion: null, unmanagedCount: 0, unmanagedGuests: [], guests,
    hosts: [{ name, declared: true, online, cpu: null, maxCpu: null, memoryBytes: null, maxMemoryBytes: null, uptimeSeconds: null, concurrentOperations: null, endpoint: null, wakeOnLanMac: "aa:bb:cc:dd:ee:ff" }],
    trust: { endpoints: [], untrusted: [], trustedAt: null, trustedBy: null, managementChanged: false },
  });
  const failed = run(215, "failed", { detail: "port 8412 is already allocated" });
  return {
    revision: null,
    labs: [{
      id: "lab", address: "home", name: "Home", valid: true, issues: [],
      installations: [
        installation("pve01", true, [machine("apps", "pve01", [service("fleet", bad ? { status: "failed", lastRun: failed } : {}), service("plane")])]),
        installation("korriban", !bad, [machine("nas", "korriban", [service("samba")])]),
      ],
    }],
  };
}

const repository = (extra: Partial<Repository> = {}): Repository => ({
  url: "https://git.example.org/lab.git", branch: "main", pollSeconds: 60, credentialKind: "none", credentialUsername: null, credentialSet: false,
  lastFetchAt: at, lastFetchError: null, headCommit: "4eb842a0c0ffee", sync: null,
  revision: { id: "rev-1", commit: "4eb842a0c0ffee", subject: "bb: 8 GiB", author: "ops", committedAt: at, loadedAt: at, valid: true, errorCount: 0, warningCount: 0, isCurrentSource: true },
  ...extra,
});

interface Lab {
  bad: boolean;
  waiting: RunSummary[];
  running: RunSummary[];
  details: Record<string, Partial<RunDetail>>;
  repository: Repository;
  agents: Agent[];
}

function serve(lab: Lab, more: Record<string, (r: RecordedRequest) => unknown> = {}) {
  const status = (r: RecordedRequest) => new URLSearchParams(r.search).get("status");
  return mockApi({
    "GET /api/auth/state": () => ({ setupRequired: false, authenticated: true, username: "ops" }),
    "GET /api/repository": () => lab.repository,
    "GET /api/notifications": () => ({ items: [], nextBefore: null }),
    "GET /api/inventory": () => inventory(lab.bad),
    "GET /api/uptime": () => ({ checks: [] }),
    "GET /api/agents": () => lab.agents,
    "GET /api/variables": () => ({ entries: [], missing: [], system: [] }),
    "GET /api/runs": (r) =>
      status(r) === "awaiting-approval" ? lab.waiting : status(r) === "running" ? lab.running : status(r) === "queued" ? [] : [...lab.waiting, ...lab.running],
    ...Object.fromEntries(
      [...lab.waiting, ...lab.running].map((r) => [`GET /api/runs/${r.id}`, () => ({ run: r, steps: [], canCancel: r.canCancel, canForceStop: false, canClose: false, canRunAgain: false, agentLabels: [], agentLabelsSetBy: "", policy: null, ...lab.details[r.id] })]),
    ),
    ...more,
  });
}

const badDay = (): Lab => ({
  bad: true,
  waiting: [run(218, "awaiting-approval", { operation: "pipeline" }), run(217, "awaiting-approval", { resourceKind: "guest", address: "home/pve01/apps", resourceId: "guest-apps", operation: "provision" })],
  running: [run(220, "running", { canCancel: true, steps: [{ id: "p", name: "plan", kind: "agent", status: "running", counts: null, planSha256: null }] }), run(221, "running", { address: "home/pve01/apps/plane" })],
  details: { "run-221": { canForceStop: true } },
  repository: repository(),
  agents: [],
});

const calmDay = (): Lab => ({ bad: false, waiting: [], running: [], details: {}, repository: repository(), agents: [] });

const bar = () => within(screen.getByRole("banner"));

describe("the top bar", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("is quiet on a calm day: All up, and no Running or Waiting", async () => {
    serve(calmDay());
    renderAt(<Layout />, { path: "/*", route: "/" });
    expect(await bar().findByRole("button", { name: "Down now: all up" })).toHaveTextContent("All up");
    expect(bar().getByRole("button", { name: /^Repository: main at 4eb842a, fetched 42 s ago$/ })).toBeVisible();
    await waitFor(() => expect(bar().queryByRole("button", { name: /^Running/ })).not.toBeInTheDocument());
    expect(bar().queryByRole("button", { name: /^Waiting/ })).not.toBeInTheDocument();
    await userEvent.setup().click(bar().getByRole("button", { name: "Down now: all up" }));
    expect(within(screen.getByRole("dialog", { name: "Down now" })).getByText("Everything is up")).toBeVisible();
  });

  it("says Not checked, in the caution tone, while nothing checks uptime, never All up", async () => {
    serve(calmDay(), { "GET /api/uptime": () => ({ checking: false, intervalSeconds: 60, generatedAt: at, checks: [] }) });
    renderAt(<Layout />, { path: "/*", route: "/services" });
    const pill = await bar().findByRole("button", { name: "Down now: uptime not checked" });
    expect(pill).toHaveTextContent("Not checked");
    expect(pill).toHaveAttribute("data-tone", "caution");
    expect(bar().queryByText("All up")).toBeNull();
  });

  it("says what is down, folds an offline node's machines into its row, and closes on Escape with the focus back", async () => {
    const user = userEvent.setup();
    serve(badDay());
    renderAt(<Layout />, { path: "/*", route: "/" });
    const down = await bar().findByRole("button", { name: "Down now: 2" });
    await user.click(down);
    const pop = within(screen.getByRole("dialog", { name: "Down now" }));
    const rows = pop.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(/fleetFailed.*Run #215 failed: port 8412 is already allocatedOpen run$/);
    expect(rows[1]).toHaveTextContent(/korribanOffline.*no route to host · with nasWake$/);
    expect(pop.getByRole("link", { name: "Open run fleet" })).toHaveAttribute("href", "/runs/run-215");
    expect(pop.getByRole("link", { name: "fleet" })).toHaveAttribute("href", "/services?peek=svc-fleet");
    expect(pop.getByRole("link", { name: /History/ })).toHaveAttribute("href", "/system/events");
    expect(pop.queryByRole("button", { name: /dismiss/i })).not.toBeInTheDocument();

    // Wake confirms first, and says what happens.
    await user.click(pop.getByRole("button", { name: "Wake korriban" }));
    expect(screen.getByRole("dialog", { name: "Wake korriban?" })).toHaveTextContent("Every connected agent sends a Wake-on-LAN packet");
    await user.click(screen.getByRole("button", { name: "Keep as is" }));

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Down now" })).not.toBeInTheDocument();
    expect(down).toHaveFocus();
  });

  it("lists the runs waiting with Review, Reject and Approve in that order, and Reject confirms with Keep as is focused", async () => {
    const user = userEvent.setup();
    const { requests } = serve(badDay(), { "POST /api/runs/run-218/steps/step-218/approve": () => ({}) });
    renderAt(<Layout />, { path: "/*", route: "/" });
    await user.click(await bar().findByRole("button", { name: "Waiting for you: 2" }));
    const pop = within(screen.getByRole("dialog", { name: "Waiting for you" }));
    const first = within(pop.getAllByRole("listitem")[0]);
    expect(first.getAllByRole("link").concat(first.getAllByRole("button")).map((b) => b.textContent)).toEqual(["Pipeline fleetapps", "Review", "Reject", "Approve"]);
    expect(first.getByRole("link", { name: "Review Pipeline fleet" })).toHaveAttribute("href", "/runs/run-218");

    await user.click(first.getByRole("button", { name: "Reject Pipeline fleet" }));
    const reject = screen.getByRole("dialog", { name: "Reject run #218?" });
    expect(reject).toHaveTextContent("The run is cancelled and nothing is applied.");
    expect(within(reject).getByRole("button", { name: "Keep as is" })).toHaveFocus();
    await user.click(within(reject).getByRole("button", { name: "Keep as is" }));

    await user.click(first.getByRole("button", { name: "Approve Pipeline fleet" }));
    const approve = screen.getByRole("dialog", { name: "Approve run #218?" });
    expect(approve).toHaveTextContent("Approving applies what this run planned or previewed, exactly as recorded.");
    await user.click(within(approve).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(requests.find((r) => r.path.endsWith("/approve"))?.body).toEqual({ planSha256: "sha", note: null }));
  });

  it("keeps the focus in the popover when an approved run leaves it, and on the page when the last one does", async () => {
    const user = userEvent.setup();
    const lab = badDay();
    serve(lab, {
      "POST /api/runs/run-218/steps/step-218/approve": () => {
        lab.waiting = lab.waiting.filter((r) => r.id !== "run-218");
        return {};
      },
      "POST /api/runs/run-217/steps/step-217/approve": () => {
        lab.waiting = [];
        return {};
      },
    });
    renderAt(<Layout />, { path: "/*", route: "/" });
    await user.click(await bar().findByRole("button", { name: "Waiting for you: 2" }));
    const pop = screen.getByRole("dialog", { name: "Waiting for you" });
    await user.click(within(pop).getByRole("button", { name: "Approve Pipeline fleet" }));
    await user.click(within(screen.getByRole("dialog", { name: "Approve run #218?" })).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(within(pop).getAllByRole("listitem")).toHaveLength(1));
    await waitFor(() => expect(pop).toHaveFocus());

    await user.click(within(pop).getByRole("button", { name: "Approve Provision apps" }));
    await user.click(within(screen.getByRole("dialog", { name: "Approve run #217?" })).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(bar().queryByRole("button", { name: /^Waiting for you/ })).toBeNull());
    await waitFor(() => expect(document.getElementById("main")).toHaveFocus());
  });

  it("lists the runs in progress with Cancel or Force stop where the run allows them, and Force stop focuses Keep as is", async () => {
    const user = userEvent.setup();
    serve(badDay());
    renderAt(<Layout />, { path: "/*", route: "/" });
    await user.click(await bar().findByRole("button", { name: "Running: 2" }));
    const pop = within(screen.getByRole("dialog", { name: "Running" }));
    expect(pop.getByRole("button", { name: "Cancel Pipeline fleet" })).toBeVisible();
    expect(pop.queryByRole("button", { name: "Force stop Pipeline fleet" })).not.toBeInTheDocument();
    expect(await pop.findByRole("button", { name: "Force stop Pipeline plane" })).toBeVisible();
    expect(pop.queryByRole("button", { name: "Cancel Pipeline plane" })).not.toBeInTheDocument();
    expect(pop.getByRole("link", { name: /Pipeline fleet/ })).toHaveAttribute("href", "/runs/run-220");
    // Under the Running heading a row says its step, never Running again.
    expect(pop.getByRole("link", { name: /Pipeline fleet/ })).toHaveTextContent(/^Pipeline fleetPlan · apps$/);
    expect(pop.getByRole("link", { name: /Pipeline plane/ })).not.toHaveTextContent(/Running/);

    await user.click(pop.getByRole("button", { name: "Force stop Pipeline plane" }));
    const stop = screen.getByRole("dialog", { name: "Force stop run #221?" });
    expect(stop).toHaveTextContent("The run becomes uncertain");
    expect(within(stop).getByRole("button", { name: "Keep as is" })).toHaveFocus();
  });

  it("syncs: the phases in place while it runs, then what the commit led to", async () => {
    const user = userEvent.setup();
    const lab = calmDay();
    lab.waiting = [run(230, "awaiting-approval", { commit: "9f00d1e5aa" })];
    const { requests, client } = (() => {
      const served = serve(lab, {
        "POST /api/repository/sync": () => {
          lab.repository = repository({ sync: { phase: "validate", startedAt: at, commit: "9f00d1e5aa", subject: "plane 0.25", author: "ops" } });
          return new Response(null, { status: 202 });
        },
      });
      const rendered = renderAt(<Layout />, { path: "/*", route: "/" });
      return { ...served, client: rendered.client };
    })();
    await user.click(await bar().findByRole("button", { name: "Sync" }));
    expect(await bar().findByRole("status", { name: "Syncing: Validate" })).toBeVisible();
    expect(requests.some((r) => r.method === "POST" && r.path === "/api/repository/sync")).toBe(true);

    // The sync ends with a new commit, which proposed one run.
    lab.repository = repository({
      headCommit: "9f00d1e5aa",
      revision: { ...repository().revision!, id: "rev-2", commit: "9f00d1e5aa", subject: "plane 0.25" },
    });
    await act(() => client.refetchQueries({ queryKey: keys.repository }));
    const pop = within(await screen.findByRole("dialog", { name: "Repository" }));
    expect(pop.getByText("plane 0.25")).toBeVisible();
    expect(await pop.findByText("1 run proposed")).toBeVisible();
    expect(pop.getByRole("link", { name: "Review" })).toHaveAttribute("href", "/runs/run-230");
    expect(pop.getByRole("button", { name: "Approve" })).toBeVisible();
  });

  it("opens the sync popover with the server's refusal, from the bar and from the command bar", async () => {
    const user = userEvent.setup();
    serve(calmDay(), { "POST /api/repository/sync": () => problem(409, "A sync is already running.") });
    renderAt(<Layout />, { path: "/*", route: "/" });
    await user.click(await bar().findByRole("button", { name: "Sync" }));
    const pop = within(await screen.findByRole("dialog", { name: "Repository" }));
    expect(await pop.findByRole("alert")).toHaveTextContent("A sync is already running.");
    // Closing it lets the refusal go.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Repository" })).not.toBeInTheDocument();

    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "sync");
    await user.keyboard("{Enter}");
    expect(await within(await screen.findByRole("dialog", { name: "Repository" })).findByRole("alert")).toHaveTextContent("A sync is already running.");
  });

  it("folds a failed fetch and a missing repository into the sync control", async () => {
    const lab = calmDay();
    lab.repository = repository({ lastFetchError: "fatal: could not read\nexit status 128" });
    serve(lab);
    const { unmount } = renderAt(<Layout />, { path: "/*", route: "/" });
    const info = await bar().findByRole("button", { name: "Repository: Fetch failed" });
    await userEvent.setup().click(info);
    expect(within(screen.getByRole("dialog", { name: "Repository" })).getByRole("button", { name: "Sync again" })).toBeVisible();
    // And Down now has a row for it.
    expect(await bar().findByRole("button", { name: "Down now: 1" })).toBeVisible();
    unmount();

    lab.repository = repository({ url: null });
    renderAt(<Layout />, { path: "/*", route: "/" });
    expect(await bar().findByRole("link", { name: "Repository: No repository" })).toHaveAttribute("href", "/system");
  });

  it("shows the four toggles and the themes beside Simple and Advanced; a swatch wears its theme and choosing one ticks it", async () => {
    const user = userEvent.setup();
    serve(calmDay());
    renderAt(<Layout />, { path: "/*", route: "/" });
    await user.click(bar().getByRole("button", { name: "View and theme" }));
    const pop = within(screen.getByRole("dialog", { name: "View and theme" }));
    expect(pop.getAllByRole("switch").map((s) => s.closest("label")!.textContent)).toEqual(["Uptime strips", "Unmanaged machines", "Services without a link", "Technical columns"]);
    await user.click(pop.getByRole("switch", { name: "Uptime strips" }));
    expect(pop.getByRole("switch", { name: "Uptime strips" })).toBeChecked();
    await user.click(pop.getByRole("button", { name: "Back to plain Simple" }));
    expect(pop.getByRole("switch", { name: "Uptime strips" })).not.toBeChecked();

    const swatches = pop.getAllByRole("radio");
    expect(swatches.map((s) => s.textContent)).toEqual(["Graphite", "Ink", "Abyss", "Plum", "Paper"]);
    expect(swatches[3].querySelector("[data-theme]")).toHaveAttribute("data-theme", "plum");
    await user.click(pop.getByRole("radio", { name: "Plum" }));
    expect(pop.getByRole("radio", { name: "Plum" })).toHaveAttribute("aria-checked", "true");
    expect(document.documentElement.dataset.theme).toBe("plum");
    expect(pop.getByRole("link", { name: /Appearance/ })).toHaveAttribute("href", "/system/appearance");

    // One tab stop, on the theme in use; the arrow keys move along the group and pick.
    expect(pop.getAllByRole("radio").map((r) => r.tabIndex)).toEqual([-1, -1, -1, 0, -1]);
    pop.getByRole("radio", { name: "Plum" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(pop.getByRole("radio", { name: "Paper" })).toHaveFocus();
    expect(pop.getByRole("radio", { name: "Paper" })).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{ArrowRight}");
    expect(pop.getByRole("radio", { name: "Graphite" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(pop.getByRole("radio", { name: "Paper" })).toHaveAttribute("aria-checked", "true");
    expect(document.documentElement.dataset.theme).toBe("paper");
  });
});

describe("the command bar", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("asks the server for nothing of its own while closed, and for the recent runs and machine details once open", async () => {
    const user = userEvent.setup();
    const { requests } = serve(badDay(), { "GET /api/guests/guest-apps": () => ({ guest: machine("apps", "pve01", []), configuration: null }) });
    renderAt(<Layout />, { path: "/*", route: "/" });
    await bar().findByRole("button", { name: "Down now: 2" });
    const own = () => requests.filter((r) => (r.path === "/api/runs" && !new URLSearchParams(r.search).get("status")) || r.path.startsWith("/api/guests/"));
    await waitFor(() => expect(requests.filter((r) => r.path === "/api/runs").length).toBeGreaterThan(0));
    expect(own()).toEqual([]);
    await user.keyboard("/");
    await waitFor(() => expect(own().map((r) => r.path).sort()).toEqual(["/api/guests/guest-apps", "/api/runs"]));
  });

  it("opens on /, filters as you type, offers nothing on an offline node, and acts on Enter through the page's confirmation", async () => {
    const user = userEvent.setup();
    serve(badDay(), { "GET /api/guests/guest-apps": () => ({ guest: machine("apps", "pve01", []), configuration: null }) });
    renderAt(<Layout />, { path: "/*", route: "/" });
    await bar().findByRole("button", { name: "Down now: 2" });
    await user.keyboard("/");
    const box = within(screen.getByRole("dialog", { name: "Search or run" }));
    const input = box.getByRole("combobox", { name: "Search or run" });
    expect(input).toHaveFocus();

    await user.type(input, "samba");
    // samba is on korriban, which is offline: it can be found, not deployed.
    expect(box.getAllByRole("option").map((o) => o.querySelector(".cmd__label")!.textContent)).toEqual(["samba"]);

    await user.clear(input);
    await user.type(input, "deploy");
    expect(box.getAllByRole("option").map((o) => o.querySelector(".cmd__label")!.textContent)).toEqual(["Deploy fleet", "Deploy plane"]);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Deploy plane?" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Keep as is" }));
    expect(screen.getByRole("button", { name: "Search or run" })).toHaveFocus();
  });

  it("keeps a destructive machine action's warning when it is started from the command bar", async () => {
    const user = userEvent.setup();
    const configuration = { actions: [{ id: "rebuild", description: null, destructive: true, onChange: false }], refused: null };
    serve(calmDay(), { "GET /api/guests/guest-apps": () => ({ guest: machine("apps", "pve01", []), configuration }) });
    renderAt(<Layout />, { path: "/*", route: "/" });
    await bar().findByRole("button", { name: "Down now: all up" });
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "rebuild");
    await screen.findByRole("option", { name: /rebuild apps/ });
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Run rebuild on apps?" })).toHaveTextContent("The workflow marks rebuild destructive");
  });

  it("opens on Ctrl K, approves through the confirmation, and closes on Escape with the focus back", async () => {
    const user = userEvent.setup();
    serve(badDay());
    renderAt(<Layout />, { path: "/*", route: "/" });
    await bar().findByRole("button", { name: "Waiting for you: 2" });
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "approve 218");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Approve run #218?" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Keep as is" }));

    await user.keyboard("{Control>}k{/Control}");
    expect(screen.getByRole("combobox")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search or run" })).toHaveFocus();
  });
});
