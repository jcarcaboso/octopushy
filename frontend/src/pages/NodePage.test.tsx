import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InstallationSummary, InstallationTrust } from "../api/types";
import { detailOf, installation, korriban, nodesApi, observed, pve01 } from "../test/nodes";
import { problem, renderAt } from "../test/utils";
import { NodePage } from "./NodePage";

// The installation page's functions, each where the node's page has it now.

const advanced = () => localStorage.setItem("octopushy.prefs", JSON.stringify({ view: "advanced", toggles: { simple: {}, advanced: {} } }));

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function renderNode(id: string) {
  return renderAt(<NodePage />, { path: "/nodes/:id", route: `/nodes/${id}` });
}

const endpoint = "https://korriban.lan:8006/";
const untrusted = (trust: Partial<InstallationTrust> = {}, extra: Partial<InstallationSummary> = {}) =>
  installation("korriban", { trust: { endpoints: [endpoint], untrusted: [endpoint], trustedAt: null, trustedBy: null, managementChanged: false, ...trust }, ...extra });

describe("a node's page: trust", () => {
  it("asks to trust a new installation with its endpoint, then shows who trusted it", async () => {
    const user = userEvent.setup();
    advanced();
    let current = untrusted();
    const { requests } = nodesApi([current], {
      "GET /api/inventory": () => ({ revision: null, labs: [{ id: "lab", address: "home", name: "Home", valid: true, issues: [], installations: [current] }] }),
      "GET /api/installations/inst-korriban": () => detailOf(current),
      "POST /api/installations/inst-korriban/trust": () => {
        current = untrusted({ untrusted: [], trustedAt: "2026-12-06T10:00:00Z", trustedBy: "ops" });
        return current.trust;
      },
    });
    renderNode("inst-korriban");

    const why = await screen.findByRole("region", { name: "New Proxmox installation" });
    expect(why).toHaveTextContent(endpoint);
    expect(await screen.findByText("Not trusted")).toBeInTheDocument();
    await user.click(within(why).getByRole("button", { name: "Trust installation" }));
    expect(requests.find((r) => r.method === "POST")?.body).toEqual({ endpoints: [endpoint] });
    expect(await screen.findByText("Trusted")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Trust installation" })).toBeNull();
    expect(screen.getByText(/by ops/)).toBeInTheDocument();
  });

  it("shows a refused trust where it was asked", async () => {
    const user = userEvent.setup();
    nodesApi([untrusted({ trustedAt: "2026-11-01T10:00:00Z", trustedBy: "ops" })], {
      "POST /api/installations/inst-korriban/trust": () => problem(409, "The installation's endpoints changed since they were shown. Review them again."),
    });
    renderNode("inst-korriban");
    const why = await screen.findByRole("region", { name: "New Proxmox endpoint" });
    await user.click(within(why).getByRole("button", { name: "Trust installation" }));
    expect(await screen.findByText(/endpoints changed since they were shown/)).toBeInTheDocument();
  });

  it("asks again when one trusted as observed only now asks to be managed", async () => {
    nodesApi([untrusted({ trustedAt: "2026-11-01T10:00:00Z", trustedBy: "ops", managementChanged: true })]);
    advanced();
    renderNode("inst-korriban");
    expect(await screen.findByRole("region", { name: "Now asks to be managed" })).toHaveTextContent(/It was trusted while it was observed only/);
    expect(await screen.findByText("Trusted as observed only")).toBeInTheDocument();
  });

  it("says what an observed-only installation is, and offers no new machine there", async () => {
    nodesApi([untrusted({}, { managed: false })]);
    renderNode("inst-korriban");
    expect(await screen.findByText(/sends its Proxmox token only to observations/)).toBeInTheDocument();
    expect(screen.getByText(/^Observations wait until you trust/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New machine here" })).toBeNull();
  });
});

describe("a node's page", () => {
  it("shows its figures, its machines with the runs that wait or failed, and its uptime", async () => {
    nodesApi();
    renderNode("inst-pve01");

    const meters = await screen.findByLabelText("CPU and memory");
    expect(meters).toHaveTextContent("CPU now23%16 cores");
    expect(meters).toHaveTextContent("Memory now41 of 128 GiB");
    expect(meters).toHaveTextContent("Memory allocated24 of 128 GiB104 GiB free");
    const machines = screen.getByRole("list", { name: "Machines on pve01" });
    expect(within(machines).getByRole("link", { name: "Open Provision #49 of bb" })).toHaveAttribute("href", "/runs/run-49");
    expect(within(machines).getByRole("link", { name: "Open Provision #44 of media" })).toHaveAttribute("href", "/runs/run-44");
    expect(within(machines).queryByText("Legacy App")).toBeNull();
    expect(screen.getByText(/2 others in Proxmox, shown in Advanced/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Uptime" })).toHaveTextContent("Up for38 d");
    // Online and observed: nothing to wake, nothing wrong.
    expect(screen.queryByRole("button", { name: /^Wake/ })).toBeNull();
  });

  it("observes now", async () => {
    const user = userEvent.setup();
    const { requests } = nodesApi(undefined, { "POST /api/installations/inst-pve01/observe": () => undefined });
    renderNode("inst-pve01");
    await user.click(await screen.findByRole("button", { name: "Observe now" }));
    await waitFor(() => expect(requests.some((r) => r.method === "POST" && r.path === "/api/installations/inst-pve01/observe")).toBe(true));
  });

  it("wakes a host that declares wakeOnLan once its observation fails, from why it is not fine", async () => {
    const user = userEvent.setup();
    const { requests } = nodesApi([korriban()], { "POST /api/installations/inst-korriban/hosts/korriban/wake": () => ({ agents: 2 }) });
    renderNode("inst-korriban");

    const why = await screen.findByRole("region", { name: "Offline" });
    expect(why).toHaveTextContent("no route to host");
    await user.click(within(why).getByRole("button", { name: "Wake" }));
    const dialog = await screen.findByRole("dialog", { name: "Wake korriban?" });
    await user.click(within(dialog).getByRole("button", { name: "Send magic packet" }));
    expect(await within(dialog).findByText(/Sent through 2 agents/)).toBeInTheDocument();
    expect(requests.filter((r) => r.method === "POST").map((r) => r.path)).toEqual(["/api/installations/inst-korriban/hosts/korriban/wake"]);
  });

  it("says why observing failed and leads to the Vault when credentials block it", async () => {
    nodesApi([installation("pve01", { observeError: "The token was refused.", observeErrorAt: "2026-12-06T09:00:00Z", observeBlockReason: "credentials" })]);
    renderNode("inst-pve01");
    const why = await screen.findByRole("region", { name: "Observing is blocked" });
    expect(why).toHaveTextContent("The token was refused.");
    expect(within(why).getByRole("link", { name: "Open Vault" })).toHaveAttribute("href", "/vault");
  });

  it("takes an observation's words as a failure when the server gives no block reason, whatever they say", async () => {
    nodesApi([installation("pve01", { observeError: "Blocked credentials: proxmox/pve01/token: missing.", observeErrorAt: "2026-12-06T09:00:00Z" })]);
    renderNode("inst-pve01");
    const why = await screen.findByRole("region", { name: "The last observation failed" });
    expect(why).toHaveTextContent("Blocked credentials: proxmox/pve01/token: missing.");
    expect(within(why).queryByRole("link", { name: "Open Vault" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Observing is blocked" })).toBeNull();
  });

  it("says what an observation waits for", async () => {
    nodesApi([installation("pve01", { observeWaiting: "Waiting for an agent with the labels [home]." })]);
    renderNode("inst-pve01");
    expect(await screen.findByText("Waiting for an agent with the labels [home].")).toBeInTheDocument();
  });

  it("lists its issues", async () => {
    const node = installation("pve01", { valid: false, issueCount: 1 });
    nodesApi([node], {
      "GET /api/installations/inst-pve01": () => detailOf(node, { issues: [{ severity: "error", file: "installation.yaml", line: 3, message: "endpoint is required", address: null }] }),
    });
    renderNode("inst-pve01");
    expect(await screen.findByRole("region", { name: "Invalid" })).toBeInTheDocument();
    expect(await screen.findByText("endpoint is required")).toBeInTheDocument();
  });

  it("shows in Advanced its connection, token, everything Proxmox reports and its definition", async () => {
    advanced();
    const node = pve01();
    nodesApi([node], {
      "GET /api/installations/inst-pve01": () => detailOf(node, { clusterName: "home", observedGuests: [observed(130, "Legacy App", 2, 4, { host: "pve01" })] }),
    });
    renderNode("inst-pve01");
    const connection = await screen.findByRole("region", { name: "Connection" });
    expect(connection).toHaveTextContent("Standalone");
    expect(connection).toHaveTextContent("Verified");
    expect(within(connection).getByRole("link", { name: "proxmox/pve01/token" })).toBeInTheDocument();
    expect(connection).toHaveTextContent("Clusterhome");
    expect(connection).toHaveTextContent("Concurrency limit2");
    expect(await screen.findByRole("region", { name: "Observed guests" })).toHaveTextContent("Legacy App");
    expect(screen.getByRole("list", { name: "Machines on pve01" })).toHaveTextContent("Legacy App");
    expect(screen.getByRole("list", { name: "Machines on pve01" })).toHaveTextContent("Template");
  });

  it("attaches a VM it does not manage, and only a VM, through New machine", async () => {
    const user = userEvent.setup();
    advanced();
    const node = pve01();
    node.unmanagedGuests.push(observed(131, "ct", 1, 1, { host: "pve01", kind: "lxc" }));
    nodesApi([node], {
      "GET /api/deploy/targets": () => ({ baseCommit: "abc", blockedReason: null, templates: [], installations: [] }),
      "GET /api/workflows": () => ({ source: "repository", repository: null, workflows: [] }),
    });
    renderNode("inst-pve01");
    const machines = await screen.findByRole("list", { name: "Machines on pve01" });
    expect(within(machines).getAllByRole("button", { name: "Attach" })).toHaveLength(1);
    await user.click(within(machines).getByRole("button", { name: "Attach" }));
    expect(await screen.findByRole("dialog", { name: "Attach VM 130" })).toBeInTheDocument();
  });
});

describe("a node's page: force delete server", () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "More for pve01" }));
    await user.click(screen.getByRole("menuitem", { name: "Force delete server" }));
    return screen.getByRole("dialog", { name: "Force delete pve01?" });
  };

  it("requires the installation's address and says what it deletes", async () => {
    const user = userEvent.setup();
    const { requests } = nodesApi(undefined, { "DELETE /api/installations/inst-pve01": () => undefined });
    renderNode("inst-pve01");
    const dialog = await open(user);
    expect(dialog).toHaveTextContent("entire installation and all its nodes");
    expect(dialog).toHaveTextContent("does not connect to Proxmox");
    const confirm = within(dialog).getByRole("button", { name: "Delete stored data" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole("textbox", { name: "Type home/pve01 to confirm" }), "home/pve01");
    await user.click(confirm);
    const request = requests.find((r) => r.method === "DELETE");
    expect(new URLSearchParams(request?.search).get("address")).toBe("home/pve01");
  });

  it("can be cancelled, and keeps a refusal in the dialog", async () => {
    const user = userEvent.setup();
    const { requests } = nodesApi(undefined, { "DELETE /api/installations/inst-pve01": () => problem(409, "Remove the installation's folder and sync first.") });
    renderNode("inst-pve01");
    let dialog = await open(user);
    await user.click(within(dialog).getByRole("button", { name: "Keep as is" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
    dialog = await open(user);
    await user.type(within(dialog).getByRole("textbox"), "home/pve01");
    await user.click(within(dialog).getByRole("button", { name: "Delete stored data" }));
    expect(await within(dialog).findByText("Remove the installation's folder and sync first.")).toBeInTheDocument();
  });
});
