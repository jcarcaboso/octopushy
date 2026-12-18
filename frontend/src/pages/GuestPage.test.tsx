import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuestConfiguration, GuestDetail, UptimeCheck } from "../api/types";
import { PREFS_KEY } from "../lib/viewPrefs";
import { guest, inventoryOf, service } from "../test/inventory";
import { runDetail } from "../test/runs";
import { mockApi, problem, renderAt } from "../test/utils";
import { GuestPage } from "./GuestPage";

const text = [
  "schemaVersion: 1",
  "type: vm",
  "hardware:",
  "  cores: 4",
  "  memory: 8192",
  "  disks:",
  "    - { size: 64, datastore: local-lvm }",
  "    - { size: 100 }",
  "network:",
  "  bridge: vmbr1",
  "  mode: static",
  "",
].join("\n");

function detail(overrides: Partial<GuestDetail> = {}, summary: Partial<GuestDetail["guest"]> = {}): GuestDetail {
  return {
    guest: { ...guest("bb", []), id: "guest-1", accessAddress: "10.15.60.12", workflow: { reference: "machine-tools@1", resolved: "machine-tools@1.4" }, ...summary },
    definitionFile: "labs/home/proxmox/pve01/guests/bb/guest.yaml",
    definitionText: text,
    issues: [],
    policy: { approval: "manual", approvalSetBy: "labs/home/proxmox/pve01/guests/bb/guest.yaml", destructive: "manual", destructiveSetBy: "octopushy.yaml" },
    agentLabels: ["home"],
    agentLabelsSetBy: "labs/home/lab.yaml",
    binding: { installation: "home/pve01", vmid: 112, boundAt: "2026-10-30T08:00:00Z" },
    desiredCommit: "4eb842aa",
    checkedCommit: "4eb842aa",
    checkedAt: "2026-11-13T08:00:00Z",
    appliedCommit: "766bf87a",
    appliedAt: "2026-11-12T08:00:00Z",
    verifiedAt: "2026-11-12T08:00:00Z",
    inSync: false,
    outputs: { vmid: 112 },
    missingSince: null,
    retiredAt: null,
    runs: [],
    configuration: null,
    managedAccess: null,
    services: [],
    hostKey: null,
    ...overrides,
  } as GuestDetail;
}

const observed = {
  vmid: 112, name: "bb", host: "pve01", status: "running", template: false, tags: ["homelab"], maxCpu: 2, maxMemoryBytes: 8 * 1024 ** 3,
  uptimeSeconds: 3 * 3600, managedBy: null, managedById: null, kind: "qemu",
};

const ssh: UptimeCheck = {
  key: "guest-ssh|home/pve01/bb", kind: "guest-ssh", installation: "home/pve01", host: "pve01", resource: "home/pve01/bb", url: "ssh://10.15.60.12:22",
  status: "up", detail: null, since: null, checkedAt: null, elapsedMs: 3, agent: null, uptime: { day: 100, week: 100, month: 99.5 },
  beats: "u".repeat(96), latency: [], daily: new Array(30).fill(100),
};

const configuration: GuestConfiguration = {
  workflow: "machine-tools@1.4",
  actions: [
    { id: "setup", description: "Set the machine up.", destructive: false, onChange: false },
    { id: "update-tools", description: "Move the tools to what the channels offer now.", destructive: false, onChange: false },
    { id: "rebuild", description: null, destructive: true, onChange: false },
  ],
  inSync: true,
  appliedAction: "setup",
  appliedCommit: "4eb842aa",
  appliedAt: "2026-11-12T08:00:00Z",
  hasSnapshot: false,
  schedules: [
    { action: "update-tools", cron: "0 6 * * *", timezone: "Europe/Madrid", nextAt: "2026-11-14T05:00:00Z", lastRunId: "run-42", lastRunNumber: 42,
      lastRunStatus: "failed", lastRunDetail: "apt could not lock.", note: null, noteAt: null },
  ],
  secrets: [{ key: "machine-tools/token", activeVersion: 2, startedVersion: 1, pending: true }],
  refused: null,
};

const route = { path: "/machines/:id", route: "/machines/guest-1" };
const advanced = () => window.localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "advanced" }));
const figure = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement!;

describe("GuestPage", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("brings the run that waits for approval to the page, with its tiles and Approve", async () => {
    const run = { ...runDetail().run, resourceId: "guest-1" };
    mockApi({
      "GET /api/guests/guest-1": () => detail({ runs: [run] }, { status: "awaiting-approval", activeRun: run, observed }),
      "GET /api/runs/run-1": () => runDetail(),
      "GET /api/uptime": () => ({ checks: [ssh] }),
    });
    renderAt(<GuestPage />, route);
    const panel = await screen.findByRole("region", { name: "Provision #12 waits for your approval" });
    expect(await within(panel).findByRole("group", { name: "What changes" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("shows a deleted folder's notice and the removal run that waits for approval together", async () => {
    const run = { ...runDetail({ operation: "destroy" }).run, resourceId: "guest-1" };
    mockApi({
      "GET /api/guests/guest-1": () => detail({ missingSince: "2026-11-13T08:00:00Z", runs: [run] }, { status: "missing", activeRun: run }),
      "GET /api/runs/run-1": () => runDetail({ operation: "destroy" }),
    });
    renderAt(<GuestPage />, route);
    expect(await screen.findByRole("region", { name: "Folder deleted" })).toBeInTheDocument();
    const waiting = await screen.findByRole("region", { name: /waits for your approval/ });
    expect(await within(waiting).findByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("shows a machine to attach and its attach run that failed together", async () => {
    const run = { ...runDetail({ operation: "attach", status: "failed", detail: "VMID 112 is not on pve01." }).run, resourceId: "guest-1" };
    mockApi({
      "GET /api/guests/guest-1": () => detail({ attachable: true, runs: [run] }, { status: "failed", lastRun: run }),
      "GET /api/runs/run-1": () => runDetail({ operation: "attach", status: "failed", detail: "VMID 112 is not on pve01." }),
    });
    renderAt(<GuestPage />, route);
    expect(await screen.findByRole("region", { name: "Not attached" })).toBeInTheDocument();
    const failed = await screen.findByRole("region", { name: "Failed" });
    expect(within(failed).getByRole("link", { name: /Open run/ })).toHaveAttribute("href", "/runs/run-1");
  });

  it("shows its size, disks and power from what Proxmox reports and the definition, and in Advanced its SSH check", async () => {
    mockApi({
      "GET /api/guests/guest-1": () => detail({}, { observed }),
      "GET /api/uptime": () => ({ checks: [ssh] }),
    });
    const first = renderAt(<GuestPage />, route);
    expect(await screen.findByRole("heading", { name: "bb", level: 1 })).toBeInTheDocument();
    expect(figure("Size")).toHaveTextContent("2 cores · 8 GiB");
    expect(figure("Disk")).toHaveTextContent("164 GiB · 2 disks");
    expect(figure("Power")).toHaveTextContent("Runningup 3 h");
    expect(screen.getByText("10.15.60.12")).toBeInTheDocument();
    // Simple leaves the check, the VMID and the network out.
    expect(screen.queryByText("SSH, 30 days")).toBeNull();
    expect(screen.queryByText("Network", { selector: "dt" })).toBeNull();
    expect(screen.queryByRole("region", { name: /waits for your approval/ })).toBeNull();
    first.unmount();

    advanced();
    renderAt(<GuestPage />, route);
    expect(await screen.findByText("SSH, 30 days")).toBeInTheDocument();
    expect(figure("SSH, 30 days")).toHaveTextContent("99.5%answers in 3 ms");
    expect(figure("Network")).toHaveTextContent("static, vmbr1");
    expect(figure("VM")).toHaveTextContent("100");
    expect(screen.getByRole("img", { name: /Uptime of bb, the last 30 days/ })).toBeInTheDocument();
  });

  it("shows an attached machine's HTTP uptime without an SSH address", async () => {
    advanced();
    mockApi({
      "GET /api/guests/guest-1": () => detail({}, { observed, accessAddress: null }),
      "GET /api/uptime": () => ({ checks: [{ ...ssh, kind: "guest-http", url: "http://10.15.40.180/", detail: "HTTP 200" }] }),
    });
    renderAt(<GuestPage />, route);
    expect(await screen.findByText("HTTP, 30 days")).toBeInTheDocument();
    expect(screen.getByText("99.5%")).toBeInTheDocument();
    expect(screen.queryByText("SSH, 30 days")).not.toBeInTheDocument();
    expect(screen.getByText("No address")).toBeInTheDocument();
  });

  it("opens the links its definition names in a new tab, and none when it names none", async () => {
    mockApi({ "GET /api/guests/guest-1": () => detail({}, { links: [{ label: "Open DNS admin", url: "https://10.15.30.11:53443/" }] }) });
    const { unmount } = renderAt(<GuestPage />, route);
    const links = await screen.findByRole("list", { name: "Links of bb" });
    const admin = within(links).getByRole("link", { name: "Open DNS admin" });
    expect(admin).toHaveAttribute("href", "https://10.15.30.11:53443/");
    expect(admin).toHaveAttribute("target", "_blank");
    expect(admin).toHaveAttribute("rel", "noreferrer");
    unmount();

    mockApi({ "GET /api/guests/guest-1": () => detail() });
    renderAt(<GuestPage />, route);
    await screen.findByRole("heading", { name: "bb", level: 1 });
    expect(screen.queryByRole("link", { name: /Open DNS admin/ })).toBeNull();
  });

  it("keeps workflow, revisions, identity and what Proxmox reports in State, policy, and outputs folded, in Advanced only", async () => {
    mockApi({ "GET /api/guests/guest-1": () => detail({}, { observed }) });
    const first = renderAt(<GuestPage />, route);
    await screen.findByRole("heading", { name: "bb", level: 1 });
    expect(screen.queryByRole("heading", { name: "State" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Policy" })).toBeNull();
    first.unmount();

    advanced();
    renderAt(<GuestPage />, route);
    const state = (await screen.findByRole("heading", { name: "State" })).closest("section")!;
    for (const term of ["Workflow", "Desired", "Applied", "In sync", "Installation", "VMID", "Bound", "Name", "Host", "Template", "Tags"]) {
      expect(within(state).getByText(term, { selector: "dt" })).toBeInTheDocument();
    }
    expect(within(state).getByText("machine-tools@1.4")).toBeInTheDocument();
    const policy = screen.getByRole("heading", { name: "Policy" }).closest("section")!;
    expect(within(policy).getByText("Agent labels")).toBeInTheDocument();
    expect(within(policy).getByText("set by labs/home/lab.yaml")).toBeInTheDocument();
    expect(screen.getByText("Outputs").closest("details")).not.toHaveAttribute("open");
    // No issues, no Issues section.
    expect(screen.queryByRole("heading", { name: /^Issues/ })).toBeNull();
  });

  it("says when Proxmox has not reported it, falls back on the declared size, and lists its issues", async () => {
    advanced();
    const issue = { severity: "warning", file: "labs/home/proxmox/pve01/guests/bb/guest.yaml", line: 4, message: "Few cores.", address: null };
    mockApi({ "GET /api/guests/guest-1": () => detail({ issues: [issue], outputs: null }) });
    renderAt(<GuestPage />, route);
    expect(await screen.findByText("Not observed: its node has not reported a VM with this VMID.")).toBeInTheDocument();
    expect(figure("Power")).toHaveTextContent("Not observed");
    expect(figure("Size")).toHaveTextContent(/^Size4 cores · .*, declared$/);
    expect(screen.getByRole("heading", { name: "Issues" }).closest("section")!.querySelector("#issues")).not.toBeNull();
    expect(screen.getByText("Few cores.")).toBeInTheDocument();
    expect(screen.queryByText("Outputs")).toBeNull();
  });

  it("says why when its VM is gone from Proxmox, or on another node than its definition says, with Accept placement", async () => {
    const missing = {
      kind: "missing", vmid: 112, declaredHost: "pve01", observedHost: null, observedAt: "2026-11-13T08:00:00Z",
      detail: "VMID 112, which this guest was created at, was not on any host at the last observation.",
    };
    mockApi({ "GET /api/guests/guest-1": () => detail({}, { drift: missing }) });
    const first = renderAt(<GuestPage />, route);
    expect(await screen.findByText("VM 112 is gone")).toBeInTheDocument();
    expect(screen.getByText(missing.detail)).toBeInTheDocument();
    first.unmount();

    const moved = { ...missing, kind: "moved", observedHost: "pve02", detail: "VMID 112 is on pve02 at the last observation." };
    mockApi({ "GET /api/guests/guest-1": () => detail({}, { observed: { ...observed, host: "pve02" }, drift: moved }) });
    renderAt(<GuestPage />, route);
    expect(await screen.findByText(moved.detail)).toBeInTheDocument();
    expect(screen.getByText("Moved to pve02")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Accept placement" })).toHaveAttribute("href", "/machines/guest-1/change?host=pve02");
  });

  it("offers Plan removal and Detach instead for a guest whose folder was deleted, and says when it was detached", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/guests/guest-1": () => detail({ missingSince: "2026-11-13T08:00:00Z" }, { status: "missing" }),
      "POST /api/guests/guest-1/detach": () => new Response(null, { status: 204 }),
    });
    const first = renderAt(<GuestPage />, route);
    const block = await screen.findByRole("region", { name: "Folder deleted" });
    expect(within(block).getByRole("button", { name: "Plan removal" })).toBeInTheDocument();
    // Nothing to change on a guest that is about to go.
    expect(screen.queryByRole("link", { name: "Change" })).toBeNull();
    await user.click(within(block).getByRole("button", { name: "Detach instead" }));
    const dialog = screen.getByRole("dialog", { name: `Detach ${guest("bb", []).address}?` });
    const confirm = within(dialog).getByRole("button", { name: "Detach, keep the machine" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole("textbox"), guest("bb", []).address);
    await user.click(confirm);
    await waitFor(() => expect(requests.some((r) => r.path === "/api/guests/guest-1/detach")).toBe(true));
    expect(requests.find((r) => r.path === "/api/guests/guest-1/detach")!.body).toEqual({ address: guest("bb", []).address });
    first.unmount();

    mockApi({
      "GET /api/guests/guest-1": () =>
        detail({ missingSince: "2026-11-13T08:00:00Z", retiredAt: "2026-11-13T09:00:00Z", detachedAt: "2026-11-13T09:00:00Z", detachedBy: "ops" },
          { status: "detached" }),
    });
    renderAt(<GuestPage />, route);
    expect(await screen.findByText(/ops detached the guest/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Detach instead" })).toBeNull();
    expect(screen.queryByText(/verified absent/)).toBeNull();
  });

  it("attaches a guest that waits for it, and offers no plan for an attached machine", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/guests/guest-1": () => detail({ attachable: true, binding: null }, { status: "pending" }),
      "POST /api/guests/guest-1/attach": () => ({ runId: "run-9" }),
      "GET /api/runs/run-9": () => new Response(null, { status: 404 }),
    });
    const first = renderAt(<GuestPage />, route);
    expect(await screen.findByText(/Octopushy did not create this VM/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Plan" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Attach" }));
    await waitFor(() => expect(requests.some((r) => r.method === "POST" && r.path === "/api/guests/guest-1/attach")).toBe(true));
    first.unmount();

    mockApi({ "GET /api/guests/guest-1": () => detail({ attachedAt: "2026-11-13T09:00:00Z", attachedBy: "ops" }, { status: "in-sync" }) });
    renderAt(<GuestPage />, route);
    expect(await screen.findByText(/ops attached this guest/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attach" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Plan" })).toBeNull();
  });

  it("says what the server says of a machine not yet created", async () => {
    mockApi({ "GET /api/guests/guest-1": () => detail({ binding: null }, { status: "pending", statusDetail: "Not created yet: approve its first plan." }) });
    renderAt(<GuestPage />, route);
    expect(await screen.findByRole("region", { name: "Pending" })).toHaveTextContent("Not created yet: approve its first plan.");
  });

  it("plans the machine from its head, and changes it through its form", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/guests/guest-1": () => detail({}, { observed }),
      "POST /api/guests/guest-1/plan": () => ({ runId: "run-9" }),
    });
    renderAt(<GuestPage />, route);
    await screen.findByRole("heading", { name: "bb", level: 1 });
    expect(screen.getByRole("link", { name: "Change" })).toHaveAttribute("href", "/machines/guest-1/change");
    await user.click(screen.getByRole("button", { name: "Plan" }));
    await waitFor(() => expect(requests.some((r) => r.method === "POST" && r.path === "/api/guests/guest-1/plan")).toBe(true));
  });

  it("runs a workflow action only when the machine can take one, naming the services on it", async () => {
    const user = userEvent.setup();
    const summary = { ...guest("bb", [service("traefik", []), service("vaultwarden", [])]), id: "guest-1", observed };
    const { requests } = mockApi({
      "GET /api/guests/guest-1": () => detail({ configuration }, summary),
      "GET /api/inventory": () => inventoryOf([summary]),
      "POST /api/guests/guest-1/configure": () => ({ runId: "run-9" }),
    });
    const first = renderAt(<GuestPage />, route);
    // A destructive action says it waits for approval.
    await user.click(await screen.findByRole("button", { name: "rebuild" }));
    expect(screen.getByText(/marks rebuild destructive/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep as is" }));
    await user.click(screen.getByRole("button", { name: "update-tools" }));
    expect(screen.queryByText(/destructive/)).toBeNull();
    const dialog = screen.getByRole("dialog", { name: "Run update-tools on bb?" });
    expect(within(dialog).getByText("2 services on bb may be interrupted while it runs")).toBeInTheDocument();
    expect(within(within(dialog).getByRole("list", { name: "Services on bb" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Ttraefik",
      "Vvaultwarden",
    ]);
    await user.click(within(dialog).getByRole("button", { name: "Run update-tools" }));
    await waitFor(() => expect(requests.find((r) => r.method === "POST" && r.path === "/api/guests/guest-1/configure")?.body).toEqual({ action: "update-tools" }));
    first.unmount();

    // A refusal stays in the dialog, in the server's words.
    mockApi({
      "GET /api/guests/guest-1": () => detail({ configuration }, summary),
      "GET /api/inventory": () => inventoryOf([summary]),
      "POST /api/guests/guest-1/configure": () => problem(409, "This guest has none yet."),
    });
    const refused = renderAt(<GuestPage />, route);
    await user.click(await screen.findByRole("button", { name: "update-tools" }));
    const again = screen.getByRole("dialog", { name: "Run update-tools on bb?" });
    await user.click(within(again).getByRole("button", { name: "Run update-tools" }));
    expect(await within(again).findByText(/This guest has none yet/)).toBeInTheDocument();
    refused.unmount();

    // Busy with a run: no action is offered.
    const busy = { ...summary, activeRun: { ...runDetail().run, status: "running" } };
    mockApi({ "GET /api/guests/guest-1": () => detail({ configuration }, busy), "GET /api/inventory": () => inventoryOf([busy]) });
    renderAt(<GuestPage />, route);
    await screen.findByRole("heading", { name: "bb", level: 1 });
    await screen.findByText(/is running/);
    expect(screen.queryByRole("button", { name: "update-tools" })).toBeNull();
  });

  it("offers no action while setup is refused, and every action to a machine not observed, since they reach it over SSH", async () => {
    const summary = { ...guest("bb", []), id: "guest-1", observed };
    mockApi({
      "GET /api/guests/guest-1": () => detail({ configuration: { ...configuration, refused: "Setup needs the host key home/bb/host-key." } }, summary),
      "GET /api/inventory": () => inventoryOf([summary]),
    });
    const first = renderAt(<GuestPage />, route);
    await screen.findByRole("heading", { name: "bb", level: 1 });
    expect(await screen.findByText(/Setup needs the host key/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "update-tools" })).toBeNull();
    first.unmount();

    // Not observed, and the inventory could not be read either.
    mockApi({ "GET /api/guests/guest-1": () => detail({ configuration }, { ...summary, observed: null }), "GET /api/inventory": () => problem(500, "Down.") });
    renderAt(<GuestPage />, route);
    expect(await screen.findByRole("button", { name: "update-tools" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "setup" })).toBeInTheDocument();
  });

  it("lists its services, each opening its panel, and its schedules with their next and last runs", async () => {
    const quiet = { action: "setup", cron: "0 3 * * 0", timezone: "UTC", nextAt: "2026-11-15T03:00:00Z", lastRunId: null, lastRunNumber: null,
      lastRunStatus: null, lastRunDetail: null, note: "Skipped: run #41 is uncertain.", noteAt: "2026-11-08T03:00:00Z" };
    const summary = { ...guest("bb", [service("traefik", [], { status: "failed" })]), id: "guest-1", observed };
    mockApi({
      "GET /api/guests/guest-1": () => detail({ configuration: { ...configuration, schedules: [...configuration.schedules, quiet] } }, summary),
      "GET /api/inventory": () => inventoryOf([summary]),
    });
    renderAt(<GuestPage />, route);
    const services = await screen.findByRole("list", { name: "Services on bb" });
    const traefik = within(services).getByRole("link", { name: /traefik/ });
    expect(traefik).toHaveAttribute("href", "/services?peek=svc-traefik");
    expect(traefik).toHaveTextContent("Failed");
    const schedules = screen.getByRole("list", { name: "Schedules" });
    expect(schedules).toHaveTextContent("update-tools0 6 * * * Europe/Madrid · apt could not lock.");
    expect(within(schedules).getByRole("link", { name: "Last run, #42" })).toHaveAttribute("href", "/runs/run-42");
    expect(within(schedules).getByText("Failed")).toBeInTheDocument();
    // One that has not fired yet says when it will, with its note, and no last run.
    const next = within(schedules).getAllByRole("listitem")[1];
    expect(next).toHaveTextContent("setup0 3 * * 0 UTC · Skipped: run #41 is uncertain.");
    expect(next).toHaveTextContent(/Next/);
    expect(within(next).queryByRole("link")).toBeNull();
  });

  it("says when setup does not start, and in Advanced shows its setup, Octopushy's key with Rotate key and the host key", async () => {
    const user = userEvent.setup();
    advanced();
    const access = {
      publicKey: "ssh-ed25519 AAAA ops", fingerprint: "SHA256:abc", version: 2, provisionedAt: "2026-11-01T08:00:00Z", lastUsedAt: null,
      keys: [{ version: 1, fingerprint: "SHA256:old", state: "old", authorizedAt: null }],
    };
    const hostKey = { pinned: { version: 1, publicKey: "ssh-ed25519 BBBB", fingerprint: "SHA256:host", createdAt: "2026-11-01T08:00:00Z", deliveredAt: null }, next: null };
    const { requests } = mockApi({
      "GET /api/guests/guest-1": () => detail({ configuration: { ...configuration, refused: "No access.user: configure runs cannot log in." }, managedAccess: access, hostKey } as Partial<GuestDetail>),
      "POST /api/guests/guest-1/access/rotate": () => ({ runId: "run-9" }),
    });
    renderAt(<GuestPage />, route);
    expect(await screen.findByRole("region", { name: "Setup does not start" })).toHaveTextContent("No access.user: configure runs cannot log in.");
    const setup = screen.getByRole("heading", { name: "Setup" }).closest("section")!;
    expect(within(setup).getByRole("list", { name: "Store values" })).toHaveTextContent("machine-tools/token active v2, last attempted with v1 Run pending");
    const section = screen.getByRole("heading", { name: "Access" }).closest("section")!;
    expect(within(section).getByText("SHA256:abc")).toBeInTheDocument();
    expect(within(section).getByText("SHA256:host")).toBeInTheDocument();
    await user.click(within(section).getByRole("button", { name: "Rotate key" }));
    await waitFor(() => expect(requests.some((r) => r.method === "POST" && r.path === "/api/guests/guest-1/access/rotate")).toBe(true));
  });

  it("marks the values that are not what was last applied, in Advanced, and none once the guest is in sync", async () => {
    advanced();
    const before = text.replace("memory: 8192", "memory: 4096").replace("bridge: vmbr1", "bridge: vmbr0");
    mockApi({ "GET /api/guests/guest-1": () => detail({ appliedDefinitionText: before }), "GET /api/uptime": () => ({ checks: [] }) });
    const first = renderAt(<GuestPage />, route);
    expect((await screen.findByText("Bridge")).parentElement).toHaveTextContent("Last applied: vmbr0");
    expect(screen.getByText("2 values not applied yet")).toBeInTheDocument();
    first.unmount();

    // In sync after a plan that changed nothing: the older text says nothing about the machine.
    mockApi({ "GET /api/guests/guest-1": () => detail({ appliedDefinitionText: before, inSync: true }), "GET /api/uptime": () => ({ checks: [] }) });
    renderAt(<GuestPage />, route);
    await screen.findByText("Bridge");
    expect(screen.queryByText(/not applied yet/)).toBeNull();
  });

  it("shows the Disk section with tabs and refresh action when a disk report is available, and omits it otherwise", async () => {
    const user = userEvent.setup();
    const gib = 1024 ** 3;
    const diskReport: NonNullable<GuestDetail["diskReport"]> = {
      runId: "run-418",
      runNumber: 418,
      action: "disk-report",
      reportedAt: "2026-12-16T03:30:00Z",
      filesystem: { path: "/", type: "btrfs", sizeBytes: Math.round(299.9 * gib), freeBytes: Math.round(144.2 * gib) },
      reclaimableBytes: Math.round(0.5 * gib),
      keptBytes: Math.round(206.7 * gib),
      categories: [
        { category: "node", eligibleBytes: Math.round(0.2 * gib), keptBytes: Math.round(3.4 * gib) },
        { category: "containers", eligibleBytes: Math.round(0.3 * gib), keptBytes: Math.round(8.2 * gib) },
      ],
      keptByReason: [
        { reason: "T3 thread", bytes: Math.round(192.2 * gib) },
        { reason: "process", bytes: Math.round(8.8 * gib) },
      ],
      largestEligible: [{ path: "podman unused images", sizeText: "0.3 GiB", detail: null }],
      largestKept: [{ path: "/home/ops/.t3/worktrees/vaulty/target", sizeText: "48.6 GiB", detail: "a T3 thread was active 4h ago" }],
      deletedOpen: [{ path: "/var/tmp/build.log (pid 4812)", sizeText: "1.8 GiB", detail: null }],
      t3: { state: "known", threads: 84, reason: null },
    };
    const withDiskConfig: GuestConfiguration = {
      ...configuration,
      actions: [...configuration.actions, { id: "disk-report", description: "List what could be freed.", destructive: false, onChange: false }],
    };

    mockApi({
      "GET /api/guests/guest-1": () => detail({ configuration: withDiskConfig, diskReport }, { observed }),
      "GET /api/uptime": () => ({ checks: [] }),
    });
    const first = renderAt(<GuestPage />, route);
    const diskHeading = await screen.findByRole("heading", { name: "Disk" });
    const section = diskHeading.closest("section")!;
    expect(within(section).getByText("144.2")).toBeInTheDocument();
    expect(within(section).getByText("0.5 GiB reclaimable")).toBeInTheDocument();
    expect(within(section).getByText("T3 thread")).toBeInTheDocument();
    expect(within(section).getByText(/Deleted files still open/)).toBeInTheDocument();
    expect(within(section).getByText("T3: 84 active threads")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: /Open run #418/ })).toHaveAttribute("href", "/runs/run-418");
    expect(figure("Disk")).toHaveTextContent("declared");

    await user.click(within(section).getByRole("tab", { name: "Reclaimable (1)" }));
    expect(within(section).getByText("podman unused images")).toBeInTheDocument();

    await user.click(within(section).getByRole("tab", { name: "Largest kept (1)" }));
    expect(within(section).getByText("/home/ops/.t3/worktrees/vaulty/target")).toBeInTheDocument();
    expect(within(section).getByText("a T3 thread was active 4h ago")).toBeInTheDocument();
    // Without clean-disk in the workflow, the reclaimable chip is static text, not a button.
    expect(within(section).queryByRole("button", { name: /Reclaim/ })).toBeNull();
    first.unmount();

    // With clean-disk available, the reclaimable chip turns into a button that opens clean-disk, and 0.0 GiB deleted-open handles stay quiet.
    const withCleanConfig: GuestConfiguration = {
      ...withDiskConfig,
      actions: [
        ...withDiskConfig.actions,
        { id: "clean-disk", description: "Reclaim eligible disk space.", destructive: false, onChange: false },
      ],
    };
    const { requests } = mockApi({
      "GET /api/guests/guest-1": () =>
        detail(
          {
            configuration: withCleanConfig,
            diskReport: {
              ...diskReport,
              action: "clean-disk",
              deletedOpen: [{ path: "/memfd:dbus-broker-log (pid 1172)", sizeText: "0.0 GiB", detail: null }],
            },
          },
          { observed },
        ),
      "POST /api/guests/guest-1/configure": () => ({ runId: "run-420" }),
      "GET /api/uptime": () => ({ checks: [] }),
    });
    const cleanView = renderAt(<GuestPage />, route);
    const cleanSection = (await screen.findByRole("heading", { name: "Disk" })).closest("section")!;
    expect(within(cleanSection).queryByText(/Deleted files still open/)).toBeNull();
    // Refresh stays wired to disk-report even after the latest report came from clean-disk.
    expect(within(cleanSection).getByRole("button", { name: "Refresh" })).toHaveAttribute("title", "Run disk-report");
    await user.click(within(cleanSection).getByRole("button", { name: "Reclaim 0.5 GiB" }));
    const cleanDialog = screen.getByRole("dialog", { name: "Run clean-disk on bb?" });
    expect(within(cleanDialog).getByText("Reclaim eligible disk space.")).toBeInTheDocument();
    await user.click(within(cleanDialog).getByRole("button", { name: "Run clean-disk" }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === "POST" && r.path === "/api/guests/guest-1/configure")?.body).toEqual({ action: "clean-disk" }),
    );
    cleanView.unmount();

    // Without a disk report, no Disk section renders.
    mockApi({
      "GET /api/guests/guest-1": () => detail({ diskReport: null }, { observed }),
      "GET /api/uptime": () => ({ checks: [] }),
    });
    renderAt(<GuestPage />, route);
    await screen.findByRole("heading", { name: "bb", level: 1 });
    expect(screen.queryByRole("heading", { name: "Disk" })).toBeNull();
  });
});
