import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunDetail, ServiceDetail, ServiceSummary, Variables } from "../api/types";
import { PINS_KEY } from "../lib/pins";
import { PREFS_KEY } from "../lib/viewPrefs";
import { check } from "../test/inventory";
import { runDetail } from "../test/runs";
import { mockApi, problem, renderAt } from "../test/utils";
import { ServicePage } from "./ServicePage";

function detail(overrides: Partial<ServiceDetail> = {}, status = "in-sync", statusDetail: string | null = null): ServiceDetail {
  return {
    service: { id: "svc-1", address: "home/korriban/krb-app-01/app", name: "app", status, statusDetail, valid: true, activeRun: null, lastRun: null,
      workflow: { reference: "web@1", resolved: "web@1.2" }, group: null, links: ["https://app.test/"], names: [], icon: null },
    guestId: "guest-1",
    guestAddress: "home/korriban/krb-app-01",
    definitionFile: "labs/home/proxmox/korriban/guests/krb-app-01/services/app/service.yaml",
    definitionText: "schemaVersion: 1\n",
    issues: [],
    policy: { approval: "automatic", approvalSetBy: "default", destructive: "automatic", destructiveSetBy: "default, following approval" },
    agentLabels: [],
    agentLabelsSetBy: null,
    stages: [
      { name: "expose", executor: "opentofu" },
      { name: "deploy", executor: "ansible" },
    ],
    appliedCommit: "e6b1282aa4d1c0ffee",
    appliedAt: "2026-11-02T08:00:00Z",
    missingSince: null,
    retiredAt: null,
    runs: [],
    removable: true,
    ...overrides,
  };
}

const route = { path: "/services/:id", route: "/services/svc-1" };
const advanced = () => window.localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "advanced" }));

describe("ServicePage", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("shows where it runs, its links with their checks, and when it was last deployed", async () => {
    const service = detail().service;
    mockApi({
      "GET /api/services/svc-1": () => detail(),
      "GET /api/uptime": () => ({ checks: [check(service.address, "https://app.test/")] }),
    });
    renderAt(<ServicePage />, route);
    expect(await screen.findByRole("heading", { name: "app", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "krb-app-01" })).toHaveAttribute("href", "/machines?peek=guest-1");
    expect(screen.getByText(/^Deployed/)).toBeInTheDocument();
    const links = await screen.findByRole("list", { name: "Links of app" });
    await waitFor(() => expect(within(links).getByText("Up")).toBeInTheDocument());
    expect(within(links).getByRole("link", { name: "Open app.test" })).toHaveAttribute("href", "https://app.test/");
    // Latency is a technical figure: Advanced shows it.
    expect(within(links).queryByText("21 ms")).toBeNull();
  });

  it("shows the workflow, its stages, the last success and the policy in Advanced, and deploys on request", async () => {
    advanced();
    const { requests } = mockApi({
      "GET /api/services/svc-1": () => detail(),
      "POST /api/services/svc-1/deploy": () => ({ runId: "run-2" }),
    });
    renderAt(<ServicePage />, route);
    const workflow = (await screen.findByRole("heading", { name: "Workflow" })).closest("section")!;
    expect(within(workflow).getByText("web@1.2")).toBeInTheDocument();
    expect(within(workflow).getByText("from @1")).toBeInTheDocument();
    expect(within(workflow).getByText("opentofu")).toBeInTheDocument();
    expect(within(workflow).getByText("ansible")).toBeInTheDocument();
    expect(within(workflow).getByText("Last success")).toBeInTheDocument();
    const policy = screen.getByRole("heading", { name: "Policy" }).closest("section")!;
    expect(within(policy).getByText("Approval")).toBeInTheDocument();
    expect(within(policy).getByText("Any agent")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));
    await waitFor(() => expect(requests.some((r) => r.method === "POST" && r.path === "/api/services/svc-1/deploy")).toBe(true));
  });

  it("keeps the definition, workflow and policy out of Simple", async () => {
    mockApi({ "GET /api/services/svc-1": () => detail() });
    renderAt(<ServicePage />, route);
    await screen.findByRole("heading", { name: "app", level: 1 });
    expect(screen.queryByRole("heading", { name: "Workflow" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Policy" })).toBeNull();
  });

  it("marks the inputs that are not what was last deployed, and none once the service is in sync", async () => {
    advanced();
    const appliedDefinitionText = "inputs:\n  app_port: 8080\n  env: { TZ: UTC }\n";
    mockApi({ "GET /api/services/svc-1": () => detail({ definitionText: appliedDefinitionText.replace("8080", "8443"), appliedDefinitionText }, "pending") });
    const first = renderAt(<ServicePage />, route);
    expect((await screen.findByText("App port")).parentElement).toHaveTextContent("Last applied: 8080");
    expect(screen.getByText("1 value not applied yet")).toBeInTheDocument();
    first.unmount();

    // In sync: the file only lays the same values out another way, and deploys the same.
    mockApi({ "GET /api/services/svc-1": () => detail({ definitionText: "inputs:\n  app_port: 8080\n  env:\n    TZ: UTC\n", appliedDefinitionText }, "in-sync") });
    renderAt(<ServicePage />, route);
    await screen.findByText("App port");
    expect(screen.queryByText(/not applied yet/)).toBeNull();
  });

  it("brings its pipeline that waits for approval to the page", async () => {
    const run = runDetail({ operation: "pipeline", resourceId: "svc-1", resourceKind: "service" });
    mockApi({
      "GET /api/services/svc-1": () => {
        const d = detail({ runs: [run.run] }, "awaiting-approval");
        return { ...d, service: { ...d.service, activeRun: run.run } };
      },
      "GET /api/runs/run-1": () => run,
    });
    renderAt(<ServicePage />, route);
    const panel = await screen.findByRole("region", { name: "Pipeline #12 waits for your approval" });
    expect(await within(panel).findByText(/Approving covers every stage, as planned/)).toBeInTheDocument();
    expect(within(panel).getByText("Pipeline document SHA-256")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("shows a deleted folder's notice and the removal run that waits for approval together", async () => {
    const run = runDetail({ operation: "remove", resourceId: "svc-1", resourceKind: "service" });
    mockApi({
      "GET /api/services/svc-1": () => {
        const d = detail({ missingSince: "2026-11-02T08:00:00Z", removable: true, runs: [run.run] }, "missing");
        return { ...d, service: { ...d.service, activeRun: run.run } };
      },
      "GET /api/runs/run-1": () => run,
    });
    renderAt(<ServicePage />, route);
    expect(await screen.findByRole("region", { name: "Folder deleted" })).toBeInTheDocument();
    const waiting = await screen.findByRole("region", { name: /waits for your approval/ });
    expect(await within(waiting).findByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("says why a deploy failed: the step's error, the log's last lines, Open run and Deploy again", async () => {
    const failed = runDetail({ id: "run-5", number: 5, operation: "pipeline", resourceId: "svc-1", resourceKind: "service", status: "failed", detail: "The deploy stage failed." });
    const step = { ...failed.steps[0], id: "step-play", name: "playbook", status: "failed" };
    const run: RunDetail = { ...failed, steps: [{ ...step, attempts: [{ ...step.attempts[0], id: "attempt-9", status: "failed", error: "Port 8412 is already allocated", logLines: 3 }] }] };
    const { requests } = mockApi({
      "GET /api/services/svc-1": () => {
        const d = detail({ runs: [run.run] }, "failed");
        return { ...d, service: { ...d.service, lastRun: run.run } };
      },
      "GET /api/runs/run-5": () => run,
      "GET /api/attempts/attempt-9/log": () => ({
        lines: [
          { sequence: 1, unixMs: 0, stream: "stdout", text: "Container app Starting" },
          { sequence: 2, unixMs: 0, stream: "stderr", text: "Bind for 0.0.0.0:8412 failed" },
        ],
        next: 2,
        finished: true,
      }),
      "POST /api/services/svc-1/deploy": () => ({ runId: "run-6" }),
    });
    renderAt(<ServicePage />, route);
    const why = await screen.findByRole("region", { name: "Failed" });
    expect(await within(why).findByText("Port 8412 is already allocated")).toBeInTheDocument();
    expect(await within(why).findByText(/Bind for 0.0.0.0:8412 failed/)).toBeInTheDocument();
    expect(within(why).getByRole("link", { name: "Open run" })).toHaveAttribute("href", "/runs/run-5");
    // A failed service deploys again from the block, not from a second button.
    expect(screen.queryByRole("button", { name: "Deploy" })).toBeNull();
    await userEvent.click(within(why).getByRole("button", { name: "Deploy again" }));
    await waitFor(() => expect(requests.some((r) => r.path === "/api/services/svc-1/deploy")).toBe(true));
  });

  it("says what a waiting service waits for", async () => {
    mockApi({ "GET /api/services/svc-1": () => detail({}, "waiting", "Waiting for the guest's setup to be applied.") });
    renderAt(<ServicePage />, route);
    expect(await screen.findByText("Waiting for the guest's setup to be applied.")).toBeInTheDocument();
  });

  it("shows the reason a deploy was refused", async () => {
    mockApi({
      "GET /api/services/svc-1": () => detail(),
      "POST /api/services/svc-1/deploy": () => problem(409, "Waiting for the guest's setup to be applied."),
    });
    renderAt(<ServicePage />, route);
    await userEvent.click(await screen.findByRole("button", { name: "Deploy" }));
    expect(await screen.findByText(/setup to be applied/)).toBeInTheDocument();
  });

  it("lists its credentials, with Show revealing in place", async () => {
    const variables: Variables = {
      entries: [{ key: "home/korriban/krb-app-01/app/web_password", visibility: "secret", description: null, version: 1, updatedAt: "2026-11-01T00:00:00Z",
        value: null, usedBy: ["home/korriban/krb-app-01/app"], latestVersion: 1, revoked: false, lines: 1, newerVersion: null, purgeExcluded: false, mustBePlain: false }],
      missing: [{ key: "home/korriban/krb-app-01/app/s3_secret", usedBy: ["home/korriban/krb-app-01/app"], mustBePlain: false }],
      system: [],
    };
    mockApi({
      "GET /api/services/svc-1": () => detail(),
      "GET /api/variables": () => variables,
      "POST /api/variables/reveal": () => ({ values: [{ key: "home/korriban/krb-app-01/app/web_password", value: "hunter2" }] }),
    });
    renderAt(<ServicePage />, route);
    const list = await screen.findByRole("list", { name: "Credentials of app" });
    expect(within(list).getByText("S3 secret").closest("li")).toHaveTextContent("Not set");
    expect(within(list).queryByText("hunter2")).toBeNull();
    await userEvent.click(within(list).getByRole("button", { name: "Show Web password" }));
    expect(await within(list).findByText("hunter2")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Hide Web password" })).toHaveAttribute("aria-pressed", "true");
  });

  it("offers Change, Upgrade, Detach and Remove as its change form allows, and Pin", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /api/services/svc-1": () => detail(),
      "GET /api/changes/form/svc-1": () => ({ upgrade: { id: "web", version: "2.0" }, canRemove: true, canDetach: true, blockedReason: null }),
    });
    renderAt(<ServicePage />, route);
    expect(await screen.findByRole("link", { name: "Change" })).toHaveAttribute("href", "/services/svc-1/change");
    await user.click(screen.getByRole("button", { name: "More for app" }));
    const menu = screen.getByRole("menu", { name: "More for app" });
    expect(await within(menu).findByRole("menuitem", { name: "Upgrade to web@2" })).toHaveAttribute("href", "/services/svc-1/change?mode=upgrade");
    expect(within(menu).getByRole("menuitem", { name: "Detach" })).toHaveAttribute("href", "/services/svc-1/change?mode=detach");
    expect(within(menu).getByRole("menuitem", { name: "Remove" })).toHaveAttribute("href", "/services/svc-1/change?mode=remove");
    await user.click(within(menu).getByRole("menuitem", { name: "Pin to Home" }));
    expect(JSON.parse(window.localStorage.getItem(PINS_KEY)!)).toEqual(["svc-1"]);
  });

  it("offers Detach instead for a deleted service without removal steps, and Plan removal when removable", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/services/svc-1": () => detail({ missingSince: "2026-11-02T08:00:00Z", removable: false }, "missing"),
      "POST /api/services/svc-1/detach": () => new Response(null, { status: 204 }),
    });
    const first = renderAt(<ServicePage />, route);
    expect(await screen.findByText(/workflow declares no removal steps/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Deploy" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Plan removal" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Detach instead" }));
    const dialog = await screen.findByRole("dialog", { name: "Detach home/korriban/krb-app-01/app?" });
    const confirm = within(dialog).getByRole("button", { name: "Detach, keep on guest" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Type home/korriban/krb-app-01/app to confirm"), "home/korriban/krb-app-01/app");
    await user.click(confirm);
    await waitFor(() => expect(requests.some((r) => r.path === "/api/services/svc-1/detach")).toBe(true));
    expect(requests.find((r) => r.path === "/api/services/svc-1/detach")!.body).toEqual({ address: "home/korriban/krb-app-01/app" });
    first.unmount();

    const removableApi = mockApi({
      "GET /api/services/svc-1": () => detail({ missingSince: "2026-11-02T08:00:00Z", removable: true }, "missing"),
      "POST /api/services/svc-1/remove": () => ({ runId: "run-9" }),
    });
    const second = renderAt(<ServicePage />, route);
    await user.click(await screen.findByRole("button", { name: "Plan removal" }));
    await waitFor(() => expect(removableApi.requests.some((r) => r.path === "/api/services/svc-1/remove")).toBe(true));
    second.unmount();

    mockApi({
      "GET /api/services/svc-1": () => detail({
        missingSince: "2026-11-02T08:00:00Z",
        retiredAt: "2026-11-02T09:00:00Z",
        detachedAt: "2026-11-02T09:00:00Z",
        detachedBy: "ops",
      }, "detached"),
    });
    renderAt(<ServicePage />, route);
    expect(await screen.findByText(/ops detached the service/)).toBeInTheDocument();
  });

  it("shows its issues", async () => {
    mockApi({
      "GET /api/services/svc-1": () => detail({ issues: [{ severity: "error", file: "service.yaml", line: 3, message: "inputs.app_port must be a number.", address: null }] }, "invalid"),
    });
    renderAt(<ServicePage />, route);
    expect(await screen.findByText("inputs.app_port must be a number.")).toBeInTheDocument();
  });

  describe("Change icon", () => {
    const withIcon = (icon: ServiceSummary["icon"]) => {
      const d = detail();
      return { ...d, service: { ...d.service, icon } };
    };

    async function open(
      icon: ServiceSummary["icon"],
      names: string[] = ["alpha.svg", "beta.png"],
      extra: Parameters<typeof mockApi>[0] = {},
      builtIn: string[] = [],
    ) {
      const api = mockApi({
        "GET /api/services/svc-1": () => withIcon(icon),
        "GET /api/icons": () => ({ names, builtIn }),
        "GET /api/inventory": () => new Response(null, { status: 404 }),
        ...extra,
      });
      renderAt(<ServicePage />, route);
      await userEvent.click(await screen.findByRole("button", { name: "More for app" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Change icon" }));
      return { ...api, dialog: await screen.findByRole("dialog", { name: "Icon for app" }) };
    }

    it("says where the icon comes from", async () => {
      const cases: [ServiceSummary["icon"], string][] = [
        [{ url: "/api/services/svc-1/icon?v=3", source: "picture" }, "Uploaded picture"],
        [{ url: "/api/icons/alpha.svg", source: "chosen" }, "Chosen: alpha.svg"],
        [{ url: "/api/icons/app.svg", source: "name" }, "Matches the service's name: app.svg"],
        [{ url: "/api/icons/pi-hole.svg", source: "builtin" }, "Built-in logo: pi-hole"],
        [null, "No icon: the page shows its first letter"],
      ];
      for (const [icon, line] of cases) {
        const { dialog } = await open(icon);
        expect(within(dialog).getByText(line)).toBeInTheDocument();
        cleanup();
      }
    });

    it("chooses a predefined icon and closes", async () => {
      const { dialog, requests } = await open(null, ["alpha.svg", "beta.png"], { "PUT /api/services/svc-1/icon/predefined": () => undefined });
      expect(within(dialog).getByRole("button", { name: "beta.png" })).toHaveTextContent("beta");
      await userEvent.click(within(dialog).getByRole("button", { name: "beta.png" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(requests.find((r) => r.method === "PUT")).toMatchObject({ path: "/api/services/svc-1/icon/predefined", body: { name: "beta.png" } });
    });

    it("keeps the dialog open with the server's message when a choice fails", async () => {
      const { dialog } = await open(null, ["alpha.svg"], { "PUT /api/services/svc-1/icon/predefined": () => problem(400, "There is no icon alpha.svg.") });
      await userEvent.click(within(dialog).getByRole("button", { name: "alpha.svg" }));
      expect(await within(dialog).findByText("There is no icon alpha.svg.")).toBeInTheDocument();
      expect(screen.getByRole("dialog", { name: "Icon for app" })).toBeInTheDocument();
    });

    it("narrows the grid by search and shows at most 60", async () => {
      const names = Array.from({ length: 75 }, (_, i) => `icon-${String(i).padStart(2, "0")}.svg`);
      const { dialog } = await open(null, names);
      expect(within(dialog).getAllByRole("listitem")).toHaveLength(60);
      expect(within(dialog).getByText("15 more: keep typing")).toBeInTheDocument();
      await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find an icon" }), "icon-7");
      expect(within(dialog).getAllByRole("listitem")).toHaveLength(5);
      expect(within(dialog).queryByText(/more: keep typing/)).toBeNull();
    });

    it("offers the built-in logos alone under no heading, and finds one typed without its dashes", async () => {
      const { dialog, requests } = await open(null, [], { "PUT /api/services/svc-1/icon/predefined": () => undefined }, ["grafana.svg", "pi-hole.svg", "traefik.svg"]);
      expect(within(dialog).getAllByRole("listitem")).toHaveLength(3);
      expect(within(dialog).queryByRole("heading", { name: "Built in" })).toBeNull();
      expect(within(dialog).getByRole("link", { name: "selfh.st/icons" })).toHaveAttribute("href", "https://selfh.st/icons");
      await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find an icon" }), "Pi hole");
      expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
      await userEvent.click(within(dialog).getByRole("button", { name: "pi-hole.svg" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(requests.find((r) => r.method === "PUT")).toMatchObject({ path: "/api/services/svc-1/icon/predefined", body: { name: "pi-hole.svg" } });
    });

    it("keeps the operator's own files apart from the built-in logos, each list with its own limit", async () => {
      const builtIn = Array.from({ length: 70 }, (_, i) => `logo-${String(i).padStart(2, "0")}.svg`);
      const { dialog } = await open(null, ["alpha.svg", "beta.png"], {}, builtIn);
      const folder = within(dialog).getByRole("group", { name: "Your icons folder" });
      const shipped = within(dialog).getByRole("group", { name: "Built in" });
      expect(within(folder).getAllByRole("listitem")).toHaveLength(2);
      expect(within(shipped).getAllByRole("listitem")).toHaveLength(60);
      expect(within(shipped).getByText("10 more: keep typing")).toBeInTheDocument();
      await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find an icon" }), "alp");
      expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
      expect(within(dialog).queryByRole("group", { name: "Built in" })).toBeNull();
      await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find an icon" }), "zzz");
      expect(within(dialog).getByText("No icon matches.")).toBeInTheDocument();
    });

    it("says so when there is nothing to choose from", async () => {
      const { dialog } = await open(null, []);
      expect(within(dialog).getByText("There are no icons to choose from.")).toBeInTheDocument();
      expect(within(dialog).queryByRole("searchbox")).toBeNull();
      expect(within(dialog).queryByRole("list")).toBeNull();
      expect(within(dialog).queryByRole("link", { name: "selfh.st/icons" })).toBeNull();
    });

    it("refuses a picture that is too large or of another type without a request", async () => {
      const { dialog, requests } = await open(null);
      const input = within(dialog).getByLabelText("Upload a picture");
      await userEvent.upload(input, new File([new Uint8Array(1024 * 1024 + 1)], "big.png", { type: "image/png" }));
      expect(within(dialog).getByText("That picture is larger than 1 MiB.")).toBeInTheDocument();
      await userEvent.upload(input, new File(["GIF89a"], "anim.gif", { type: "image/gif" }), { applyAccept: false });
      expect(within(dialog).getByText("That is not a PNG, JPEG, WebP or SVG image.")).toBeInTheDocument();
      expect(requests.some((r) => r.method === "PUT")).toBe(false);
    });

    it("uploads a picture with its own type and closes", async () => {
      const { dialog, requests } = await open(null, [], { "PUT /api/services/svc-1/icon/picture": () => undefined });
      await userEvent.upload(within(dialog).getByLabelText("Upload a picture"), new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "logo.svg", { type: "image/svg+xml" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const put = requests.find((r) => r.method === "PUT")!;
      expect(put).toMatchObject({ path: "/api/services/svc-1/icon/picture", type: "image/svg+xml" });
      expect(await (put.body as Blob).text()).toBe("<svg xmlns='http://www.w3.org/2000/svg'/>");
    });

    it("offers the default only for a picture or a chosen file, and deletes the service's own icon", async () => {
      for (const icon of [null, { url: "/api/icons/app.svg", source: "name" }]) {
        const { dialog } = await open(icon);
        expect(within(dialog).queryByRole("button", { name: "Use the default" })).toBeNull();
        cleanup();
      }
      const chosen = await open({ url: "/api/icons/alpha.svg", source: "chosen" });
      expect(within(chosen.dialog).getByRole("button", { name: "Use the default" })).toBeInTheDocument();
      cleanup();
      const { dialog, requests } = await open({ url: "/api/services/svc-1/icon?v=1", source: "picture" }, [], { "DELETE /api/services/svc-1/icon": () => undefined });
      await userEvent.click(within(dialog).getByRole("button", { name: "Use the default" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(requests.find((r) => r.method === "DELETE")?.path).toBe("/api/services/svc-1/icon");
    });
  });
});
