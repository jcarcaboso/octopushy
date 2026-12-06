import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangePreview, DeployTargets, WorkflowCatalog } from "../api/types";
import worker from "../test/fixtures/octopushy-worker.inputs.schema.json";
import { installation, korriban, nodesApi, pve01, small } from "../test/nodes";
import type { RecordedRequest } from "../test/utils";
import { NewMachineButton, NewMachineDialog } from "./NewMachine";
import { ViewPrefsProvider } from "./ViewPrefsProvider";

// What the Deploy page's tests proved, in the dialog that replaced it, and the node choice it adds.

const base = "4b1d0c0ffee4b1d0c0ffee4b1d0c0ffee4b1d0c0";
const file = "labs/home/proxmox/pve01/guests/w2/guest.yaml";

const workerVersion = (version: string) => ({
  id: "octopushy-worker", version, commit: base, usable: true, issue: null, manages: "vm",
  description: "A Fedora VM running an Octopushy agent.", inputs: worker, secrets: ["worker_enrollment_token"], setup: true, managedHostKey: false,
  ui: {
    vmid: { generate: "next-vmid" },
    access: { user: "ops" },
    secrets: {
      worker_enrollment_token: { generate: "agent-enrollment-token", labels: "inputs.worker_agent_labels" },
      worker_extra_key: { requiredWhen: { pointer: "/inputs/worker_agent_labels", value: "extra" } },
    },
  },
});

const catalog: WorkflowCatalog = {
  source: "repository",
  repository: "https://github.com/example/lab-workflows.git",
  workflows: [
    { id: "octopushy-worker", manages: "vm", description: "A Fedora VM running an Octopushy agent.", versions: [workerVersion("1.1"), workerVersion("1.0")] },
    { id: "lxc-basic", manages: "container", description: "A Debian container.",
      versions: [{ id: "lxc-basic", version: "1.2", commit: base, usable: true, issue: null, manages: "container", description: null, inputs: null, secrets: [],
        setup: false, managedHostKey: false, ui: null }] },
    { id: "web", manages: "service", description: "A web service.",
      versions: [{ id: "web", version: "2.0", commit: base, usable: true, issue: null, manages: "service", description: "A web service.", inputs: null, secrets: [],
        setup: false, managedHostKey: false, ui: null }] },
  ],
};

const target = (name: string, extra: Partial<DeployTargets["installations"][number]> = {}): DeployTargets["installations"][number] => ({
  address: `home/${name}`, lab: "home", name, type: "standalone", managed: true, reason: null,
  hosts: [{ name, declared: true, observed: true, status: "online" }], guests: [], agentLabels: ["home"], observedAt: "2026-11-04T09:00:00Z",
  id: `inst-${name}`, vmidProblem: null, ...extra,
});

const targets: DeployTargets = {
  baseCommit: base,
  blockedReason: null,
  templates: ["fedora-44"],
  installations: [
    target("pve01", { guests: [{ address: "home/pve01/bb", name: "bb", workflow: "machine-tools@1", valid: true }] }),
    target("small"),
    target("korriban"),
    target("ziost", { managed: false, hosts: [],
      reason: "home/ziost is observed only (manage: false): Octopushy changes nothing there, so nothing can be deployed to it." }),
  ],
};

const diff = `diff --git a/${file} b/${file}
new file mode 100644
--- /dev/null
+++ b/${file}
@@ -0,0 +1,4 @@
+schemaVersion: 1
+type: vm
+host: pve01
+vmid: 311
`;

function preview(overrides: Partial<ChangePreview> = {}): ChangePreview {
  return {
    kind: "create-guest", address: "home/pve01/w2", subject: "w2: deploy octopushy-worker@1 on home/pve01, host pve01, VMID 311",
    message: "w2: deploy octopushy-worker@1\n\nOctopushy-Change: <given when committed>\n", baseCommit: base, files: [file], diff, valid: true,
    issues: [], fieldIssues: [], refused: null, nextVmid: null,
    reviewedRelease: `octopushy-worker@1.1 at ${base}`, reviewDigest: "d".repeat(64),
    generated: [{ secret: "worker_enrollment_token", key: "proxmox/pve01/w2/worker_enrollment_token", generator: "agent-enrollment-token",
      detail: "a one-time enrollment token for an agent named w2, labels [home], valid for 72 hours" }],
    ...overrides,
  };
}

const change = { id: "change-1", kind: "create-guest", resourceKind: "guest", resourceId: null, address: "home/pve01/w2", author: "ops",
  message: "w2: deploy", baseCommit: base, commit: base, commitUrl: null, revisionId: null, status: "committed", detail: null, files: [file],
  runs: [], createdAt: "2026-11-04T09:00:00Z", syncedAt: null, updatedAt: "2026-11-04T09:00:00Z", vmid: 311, preApproval: null,
  preApprovalDetail: null, generatedKeys: [] };

function api(extra: Record<string, (r: RecordedRequest) => unknown> = {}) {
  return nodesApi([pve01(), small(), korriban(), installation("ziost", { managed: false })], {
    "GET /api/deploy/targets": () => targets,
    "GET /api/workflows": () => catalog,
    "GET /api/variables": () => ({ entries: [{ key: "shared/token" }], missing: [], system: [] }),
    "GET /api/deploy/vmid": () => ({ installation: "home/pve01", vmid: 311, from: 100 }),
    "POST /api/deploy/preview": () => preview(),
    "POST /api/deploy": () => change,
    ...extra,
  });
}

const onClose = vi.fn();

function renderDialog(props: Partial<ComponentProps<typeof NewMachineDialog>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ViewPrefsProvider>
        <MemoryRouter initialEntries={["/nodes"]}>
          <Routes>
            <Route path="/nodes" element={<NewMachineDialog onClose={onClose} {...props} />} />
            <Route path="/changes/:id" element={<p>The change page</p>} />
          </Routes>
        </MemoryRouter>
      </ViewPrefsProvider>
    </QueryClientProvider>,
  );
}

const sentPreview = (requests: RecordedRequest[]) => requests.filter((r) => r.method === "POST" && r.path === "/api/deploy/preview").at(-1)!.body as Record<string, unknown>;

afterEach(() => {
  vi.unstubAllGlobals();
  onClose.mockReset();
});

describe("New machine", () => {
  it("picks the online node that fits best and shows its room before and after", async () => {
    api();
    renderDialog({ size: { cores: 2, memoryGiB: 4 } });

    const pve01 = await screen.findByRole("radio", { name: /pve01/ });
    expect(pve01).toBeChecked();
    expect(pve01.closest("label")).toHaveTextContent("Best fit");
    expect(screen.getByRole("radio", { name: /small/ }).closest("label")).toHaveTextContent("2 GiB short");
    expect(screen.getByRole("radio", { name: /korriban/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /ziost/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /ziost/ }).closest("label")).toHaveTextContent("observed only");
    const room = screen.getByRole("region", { name: "Room on pve01" });
    expect(room).toHaveTextContent("Cores10 → 12 of 16");
    expect(room).toHaveTextContent("Memory24 → 28 of 128 GiB");

  });

  it("lists a node that still needs trust or does not declare its host, disabled, with why", async () => {
    const untrusted = small();
    untrusted.trust = { ...untrusted.trust, untrusted: ["https://small.lan:8006/"] };
    const undeclared = pve01();
    undeclared.hosts = [{ ...undeclared.hosts[0], declared: false }];
    nodesApi([undeclared, untrusted, korriban()], { "GET /api/deploy/targets": () => targets, "GET /api/workflows": () => catalog });
    renderDialog({ size: { cores: 2, memoryGiB: 4 } });
    const trust = await screen.findByRole("radio", { name: /small/ });
    expect(trust).toBeDisabled();
    expect(trust.closest("label")).toHaveTextContent("Needs trust");
    // The deploy targets say pve01's host is declared; the inventory, which Nodes shows, says it is not.
    expect(screen.getByRole("radio", { name: /pve01/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /pve01/ }).closest("label")).toHaveTextContent("Not declared in installation.yaml");
  });

  it("starts on the node it is given, even one that has no room, and says so", async () => {
    api();
    renderDialog({ node: "inst-small", size: { cores: 2, memoryGiB: 4 } });
    expect(await screen.findByRole("radio", { name: /small/ })).toBeChecked();
    expect(screen.getByRole("region", { name: "Room on small" })).toHaveTextContent("Cores6 → 8 of 4");
  });

  it("offers VMs, and shows a container workflow it cannot make yet, with its own picture", async () => {
    api();
    renderDialog();
    expect(await screen.findByRole("radio", { name: /octopushy-worker/ })).toBeChecked();
    const container = screen.getByRole("radio", { name: /lxc-basic/ });
    expect(container).toBeDisabled();
    expect(container.closest("label")).toHaveTextContent("Container · 1.2 · in Git for now");
    expect(within(container.closest("label")!).getByRole("img", { name: "Container" })).toBeInTheDocument();
    expect(within(screen.getByRole("radio", { name: /octopushy-worker/ }).closest("label")!).getByRole("img", { name: "VM" })).toBeInTheDocument();
  });

  it("takes a memory size with a decimal as typed, and sends it in MiB", async () => {
    const user = userEvent.setup();
    const { requests } = api();
    renderDialog({ size: { cores: 2, memoryGiB: 4 } });
    const memory = await screen.findByLabelText("Memory, GiB");
    for (const [typed, mib] of [["1.5", 1536], ["0.5", 512], ["2,5", 2560]] as const) {
      await user.clear(memory);
      await user.type(memory, typed);
      expect(memory).toHaveValue(typed);
      expect(screen.getByRole("region", { name: /^Room on/ })).toHaveTextContent(`Memory24 → ${24 + mib / 1024} of 128 GiB`);
    }
    await user.type(screen.getByLabelText("Name"), "w2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Review" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByText(/\+vmid: 311/);
    expect((sentPreview(requests).hardware as { memory: number }).memory).toBe(2560);
  });

  it("reviews the exact diff and deploys with approval, the size written into the form", async () => {
    const user = userEvent.setup();
    const { requests } = api();
    renderDialog({ size: { cores: 2, memoryGiB: 4 } });

    await user.type(await screen.findByLabelText("Name"), "w2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Review" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Review" }));

    expect(await screen.findByText(/a one-time enrollment token for an agent named w2/)).toBeInTheDocument();
    expect(screen.getByText(/\+vmid: 311/)).toBeInTheDocument();
    const sent = sentPreview(requests);
    expect(sent).toMatchObject({
      kind: "create-guest", baseCommit: base, parent: "home/pve01", name: "w2", workflow: "octopushy-worker@1", host: "pve01", vmid: 311,
      template: null, accessUser: "ops", hostKey: "proxmox/pve01/w2/host-key", approveAtDeploy: false,
      secrets: { worker_enrollment_token: { generate: "agent-enrollment-token", labels: ["home"], name: "w2" } },
    });
    expect(sent.hardware).toEqual({ disks: [{}], cores: 2, memory: 4096 });

    await user.click(screen.getByRole("checkbox", { name: /Approve the plan in the same click/ }));
    await user.click(screen.getByRole("button", { name: "Deploy and approve" }));
    expect(await screen.findByText("The change page")).toBeInTheDocument();
    const deployed = requests.find((r) => r.method === "POST" && r.path === "/api/deploy")!.body as Record<string, unknown>;
    expect(deployed).toMatchObject({ approveAtDeploy: true, name: "w2", vmid: 311, reviewedRelease: `octopushy-worker@1.1 at ${base}`,
      reviewDigest: "d".repeat(64) });
  });

  it("says the nodes could not be loaded instead of waiting for ever", async () => {
    api({ "GET /api/inventory": () => new Response(JSON.stringify({ title: "The database is down." }), { status: 500, headers: { "content-type": "application/problem+json" } }) });
    renderDialog();
    expect(await screen.findByText("The nodes could not be loaded")).toBeInTheDocument();
  });

  it("follows a name or node changed after More options in what it generated, and keeps what was typed by hand", async () => {
    const user = userEvent.setup();
    const { requests } = api({
      "GET /api/variables": () => ({ entries: [{ key: "shared/token" }, { key: "system/agent-ca/private-key" }], missing: [], system: [] }),
    });
    renderDialog();
    await user.type(await screen.findByLabelText("Name"), "w2");
    await user.click(screen.getByRole("button", { name: "More options" }));
    const token = () => screen.getByRole("group", { name: /worker_enrollment_token/ });
    expect(within(token()).getByLabelText("Agent name")).toHaveValue("w2");
    expect(screen.getByLabelText("Host key, as a store key")).toHaveValue("proxmox/pve01/w2/host-key");
    // The store key suggestions leave the server's own keys out.
    const extra = screen.getByRole("group", { name: /worker_extra_key/ });
    await user.click(within(extra).getByRole("radio", { name: /store/i }));
    const options = [...document.querySelectorAll("datalist option")].map((o) => o.getAttribute("value"));
    expect(options).toContain("shared/token");
    expect(options).not.toContain("system/agent-ca/private-key");
    await user.click(within(extra).getByRole("radio", { name: "Leave it out" }));

    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "w3");
    await user.click(screen.getByRole("radio", { name: /small/ }));
    await user.click(screen.getByRole("button", { name: "More options" }));
    expect(within(token()).getByLabelText("Agent name")).toHaveValue("w3");
    expect(screen.getByLabelText("Host key, as a store key")).toHaveValue("proxmox/small/w3/host-key");

    // Typed by hand, it stays through another change of name.
    await user.clear(within(token()).getByLabelText("Agent name"));
    await user.type(within(token()).getByLabelText("Agent name"), "builder");
    await user.clear(screen.getByLabelText("Host key, as a store key"));
    await user.type(screen.getByLabelText("Host key, as a store key"), "keys/w3-host");
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.type(screen.getByLabelText("Name"), "x");
    await user.click(screen.getByRole("button", { name: "Review" }));
    await waitFor(() =>
      expect(sentPreview(requests)).toMatchObject({
        name: "w3x", parent: "home/small", hostKey: "keys/w3-host",
        secrets: { worker_enrollment_token: { generate: "agent-enrollment-token", name: "builder" } },
      }));
  });

  it("keeps the whole form one click further: release and pin, VMID, template, inputs, secrets, access", async () => {
    const user = userEvent.setup();
    const { requests } = api();
    renderDialog();
    await user.type(await screen.findByLabelText("Name"), "w2");
    await user.click(screen.getByRole("button", { name: "More options" }));

    expect(screen.getByLabelText("Release")).toHaveValue("1");
    await user.click(screen.getByRole("checkbox", { name: "Pin @1.1" }));
    await waitFor(() => expect(screen.getByLabelText("VMID")).toHaveValue("311"));
    await user.selectOptions(screen.getByLabelText("Template"), "fedora-44");
    expect(screen.getByText("worker_server_url")).toBeInTheDocument();
    const token = screen.getByRole("group", { name: /worker_enrollment_token/ });
    expect(within(token).getByRole("radio", { name: /Generate a one-time agent enrollment token/ })).toBeChecked();
    expect(within(token).getByText("proxmox/pve01/w2/worker_enrollment_token")).toBeInTheDocument();
    expect(within(token).getByLabelText("Labels")).toHaveValue("home");
    const extra = screen.getByRole("group", { name: /worker_extra_key/ });
    expect(within(extra).getByText("optional")).toBeInTheDocument();
    expect(within(extra).getByRole("radio", { name: "Leave it out" })).toBeChecked();
    expect(screen.getByLabelText("Login")).toHaveValue("ops");
    expect(screen.getByLabelText("Host key, as a store key")).toHaveValue("proxmox/pve01/w2/host-key");

    await user.click(screen.getByRole("button", { name: "Review" }));
    await waitFor(() => expect(sentPreview(requests)).toMatchObject({ workflow: "octopushy-worker@1.1", template: "fedora-44" }));
  });

  it("deploys without approval when the box is left unticked", async () => {
    const user = userEvent.setup();
    const { requests } = api();
    renderDialog();
    await user.type(await screen.findByLabelText("Name"), "w2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Review" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Review" }));
    await user.click(await screen.findByRole("button", { name: "Deploy" }));
    expect(await screen.findByText("The change page")).toBeInTheDocument();
    expect(requests.find((r) => r.method === "POST" && r.path === "/api/deploy")!.body).toMatchObject({ approveAtDeploy: false });
  });

  it("offers the next free VMID when the reviewed one was taken at deploy", async () => {
    const user = userEvent.setup();
    const { requests } = api({
      "POST /api/deploy": () =>
        new Response(JSON.stringify({ changeId: "c", reason: "vmid-taken", message: "VMID 311 is not free on home/pve01: declared by home/pve01/other. The next free VMID is 312; review the deploy again with it.",
          issues: [], fieldIssues: [{ pointer: "/vmid", message: "Taken." }], nextVmid: 312 }), { status: 409, headers: { "content-type": "application/json" } }),
    });
    renderDialog();
    await user.type(await screen.findByLabelText("Name"), "w2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Review" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Review" }));
    await user.click(await screen.findByRole("button", { name: "Deploy" }));
    expect(await screen.findByText(/VMID 311 is not free on home\/pve01/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Use VMID 312 and review again/ }));
    await waitFor(() => expect(sentPreview(requests)).toMatchObject({ vmid: 312 }));
    expect(screen.queryByText("The change page")).toBeNull();
  });

  it("offers no VMID without a usable observation, and asks for one", async () => {
    const user = userEvent.setup();
    const problem = "home/pve01 has not been observed successfully since 2026-11-04 08:00 UTC, more than 15 minutes ago. Refresh its observation first.";
    const { requests } = api({
      "GET /api/deploy/vmid": () => ({ installation: "home/pve01", vmid: null, from: 100, problem }),
      "POST /api/installations/inst-pve01/observe": () => undefined,
    });
    renderDialog();
    expect(await screen.findByText(problem, { exact: false })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), "w2");
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
    expect(screen.getByText("It needs a VMID: set one under More options.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Observe now" }));
    await waitFor(() => expect(requests.some((r) => r.method === "POST" && r.path === "/api/installations/inst-pve01/observe")).toBe(true));
  });

  it("does not let an invalid deploy past its review", async () => {
    const user = userEvent.setup();
    api({ "POST /api/deploy/preview": () => preview({ valid: false, issues: [{ severity: "error", file, line: 4, message: "memory must be at least 256", address: null }],
      fieldIssues: [{ pointer: "/hardware/memory", message: "must be at least 256" }] }) });
    renderDialog();
    await user.type(await screen.findByLabelText("Name"), "w2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Review" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("It does not validate")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Back to the form/ }));
    expect(await screen.findByText("must be at least 256")).toBeInTheDocument();
  });

  it("asks for a store key before reviewing when a required secret has none", async () => {
    const user = userEvent.setup();
    const needsKey = { ...catalog, workflows: [{ ...catalog.workflows[0]!, versions: [{ ...workerVersion("1.1"), secrets: ["worker_enrollment_token", "plain"] }] }] };
    const { requests } = api({ "GET /api/workflows": () => needsKey });
    renderDialog();
    await user.type(await screen.findByLabelText("Name"), "w2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Review" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("A secret needs a store key")).toBeInTheDocument();
    expect(requests.some((r) => r.path === "/api/deploy/preview")).toBe(false);
    await user.type(within(screen.getByRole("group", { name: /^plain/ })).getByLabelText("Store key"), "shared/token");
    await user.click(screen.getByRole("button", { name: "Review" }));
    await waitFor(() => expect(sentPreview(requests)).toMatchObject({ secrets: { plain: { store: "shared/token" } } }));
  });

  it("attaches a VM that exists: where it is comes from Proxmox, and it brings its own keys", async () => {
    const user = userEvent.setup();
    const { requests } = api();
    renderDialog({ attach: { installation: "home/pve01", host: "pve01", vmid: "120", name: "legacy-app" } });

    expect(await screen.findByRole("dialog", { name: "Attach VM 120" })).toBeInTheDocument();
    expect(await screen.findByRole("radio", { name: /pve01/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /small/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /lxc-basic/ })).toBeDisabled();
    expect(screen.getByLabelText("Name")).toHaveValue("legacy-app");
    expect(screen.queryByText(/A new service/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "More options" }));
    expect(screen.getByLabelText("VMID")).toHaveValue("120");
    expect(screen.getByLabelText("VMID")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: /Next free/ })).toBeNull();
    expect(screen.queryByLabelText("Template")).toBeNull();
    expect(screen.getByLabelText("SSH key, as a store key")).toHaveValue("proxmox/pve01/legacy-app/ssh-key");
    expect(screen.getByLabelText("Host key, as a store key")).toHaveValue("proxmox/pve01/legacy-app/host-key");
    await user.click(screen.getByRole("button", { name: "Review" }));

    await waitFor(() =>
      expect(sentPreview(requests)).toMatchObject({
        attach: true, vmid: 120, host: "pve01", name: "legacy-app", template: null, approveAtDeploy: false,
        sshKey: "proxmox/pve01/legacy-app/ssh-key", hostKey: "proxmox/pve01/legacy-app/host-key",
      }));
    expect(screen.queryByRole("checkbox", { name: /Approve the plan/ })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Commit the attach" }));
    expect(await screen.findByText("The change page")).toBeInTheDocument();
  });

  it("deploys a new service on a machine, one click away", async () => {
    const user = userEvent.setup();
    const { requests } = api();
    renderDialog();
    await user.click(await screen.findByRole("button", { name: "A new service on a machine instead" }));
    expect(await screen.findByRole("dialog", { name: "New service" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /web/ })).toBeChecked();
    await user.selectOptions(screen.getByLabelText("Machine"), "home/pve01/bb");
    await user.type(screen.getByLabelText("Name"), "app");
    await user.click(screen.getByRole("button", { name: "Review" }));
    await waitFor(() => expect(sentPreview(requests)).toMatchObject({ kind: "create-service", parent: "home/pve01/bb", name: "app", workflow: "web@2" }));
  });

  it("opens from its button with the node given", async () => {
    const user = userEvent.setup();
    api();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ViewPrefsProvider>
          <MemoryRouter>
            <NewMachineButton node="home/small/small" label="New machine here" />
          </MemoryRouter>
        </ViewPrefsProvider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "New machine here" }));
    expect(await screen.findByRole("radio", { name: /small/ })).toBeChecked();
  });
});
