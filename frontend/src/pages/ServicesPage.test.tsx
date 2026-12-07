import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Inventory, RunSummary, Uptime, Variable, Variables } from "../api/types";
import { PINS_KEY } from "../lib/pins";
import { PREFS_KEY } from "../lib/viewPrefs";
import { check, guest, inventoryOf, service } from "../test/inventory";
import { mockApi, renderAt } from "../test/utils";
import { Popover } from "../components/topbar/Popover";
import { triggerProps, usePopover } from "../components/topbar/popoverState";
import { ServicesPage } from "./ServicesPage";

const failedRun: RunSummary = {
  id: "run-51", number: 51, operation: "pipeline", resourceId: "svc-jellyfin", resourceKind: "service", address: "home/pve01/media/jellyfin",
  status: "failed", detail: "The deploy stage failed.", reason: "revision", commit: null, createdAt: "2026-11-12T08:00:00Z",
  startedAt: "2026-11-12T08:00:00Z", finishedAt: "2026-11-12T08:02:00Z", currentStep: null, waiting: null, steps: [], canCancel: false,
};
const waitingRun: RunSummary = { ...failedRun, id: "run-47", number: 47, resourceId: "svc-app", address: "home/pve01/web/app", status: "awaiting-approval", detail: null, finishedAt: null };

const inventory = inventoryOf([
  guest("media", [service("jellyfin", ["https://jellyfin.home.example.org/"], { status: "failed", lastRun: failedRun })]),
  guest("web", [
    service("traefik", ["https://traefik.home.example.org/dashboard/"], { icon: { url: "/api/icons/traefik.svg", source: "name" }, workflow: { reference: "traefik@2", resolved: "traefik@2.0" } }),
    service("app", ["https://app.home.example.org/"], { status: "awaiting-approval", activeRun: waitingRun }),
  ]),
  guest("dns", [service("technitium", ["tcp://dns.ops.example.org:53"])]),
  guest("data", [service("postgres", [])]),
]);

const uptime: Uptime = {
  checking: true, intervalSeconds: 60, generatedAt: "2026-11-12T09:00:00Z",
  checks: [
    check("home/pve01/media/jellyfin", "https://jellyfin.home.example.org/", "down"),
    check("home/pve01/web/traefik", "https://traefik.home.example.org/dashboard/"),
    check("home/pve01/web/app", "https://app.home.example.org/"),
  ],
};

const variable = (key: string, usedBy: string[]): Variable => ({
  key, visibility: "secret", description: null, version: 1, updatedAt: "2026-11-01T00:00:00Z", value: null, usedBy, latestVersion: 1,
  revoked: false, lines: 1, newerVersion: null, purgeExcluded: false, mustBePlain: false,
});
const variables: Variables = {
  entries: [
    variable("home/pve01/web/traefik/dashboard_password", ["home/pve01/web/traefik"]),
    variable("home/pve01/web/app/web_password", ["home/pve01/web/app"]),
    variable("dns/technitium/api-token", ["home/pve01/web/app"]),
  ],
  missing: [],
  system: [],
};

/** Where the router is, for the address the list writes. */
function Where() {
  const location = useLocation();
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>;
}
const where = () => screen.getByTestId("where").textContent;

function show(route = "/services", data: Inventory = inventory, extra: Parameters<typeof mockApi>[0] = {}) {
  const api = mockApi({
    "GET /api/inventory": () => data,
    "GET /api/uptime": () => uptime,
    "GET /api/variables": () => variables,
    ...extra,
  });
  renderAt(
    <>
      <ServicesPage />
      <Where />
    </>,
    { path: "*", route },
  );
  return api;
}

/** The names of the rows, in order: each row's first link is its name, and a group's head has none. */
const names = () => screen.getAllByRole("row").slice(1).flatMap((row) => within(row).queryAllByRole("link").slice(0, 1).map((link) => link.textContent));
const table = () => screen.findByRole("table", { name: "Services" });

describe("Services", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("lists the services under their domain, worst first, with the cause in words and the state as an icon and a word", async () => {
    show();
    await table();
    expect(screen.getByRole("heading", { name: "Services" }).parentElement).toHaveTextContent("Services5");
    // Simple tucks the fine service without a link behind one line; the count still has it.
    expect(names()).toEqual(["jellyfin", "app", "traefik", "technitium"]);
    const jellyfin = screen.getByRole("link", { name: "jellyfin" }).closest<HTMLElement>("[role=row]")!;
    expect(jellyfin).toHaveTextContent("Pipeline #51 failed: The deploy stage failed.");
    expect(within(jellyfin).getByText("Failed")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "app" }).closest("[role=row]")).toHaveTextContent("Pipeline #47 waits for you");
    expect(screen.getByRole("columnheader", { name: /State/ })).toHaveAttribute("aria-sort", "ascending");
  });

  it("unfolds the services without a link, and shows them at once with the toggle", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(screen.getByRole("button", { name: "1 more without a link" }));
    expect(screen.getByRole("link", { name: "postgres" })).toBeInTheDocument();
  });

  it("sorts by a column head, in the address, and flips on a second press", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(screen.getByRole("button", { name: "Service" }));
    expect(where()).toBe("/services?sort=name");
    expect(screen.getByRole("columnheader", { name: /Service/ })).toHaveAttribute("aria-sort", "ascending");
    // Within each domain: home.example.org, then ops.example.org.
    expect(names()).toEqual(["app", "jellyfin", "traefik", "technitium"]);
    await user.click(screen.getByRole("button", { name: /Service/ }));
    expect(where()).toBe("/services?sort=-name");
    expect(names()).toEqual(["traefik", "jellyfin", "app", "technitium"]);
  });

  it("reads its sort and filter from the address", async () => {
    show("/services?sort=machine&show=attention");
    await table();
    // By machine: media, then web.
    expect(names()).toEqual(["jellyfin", "app"]);
    expect(screen.getByRole("button", { name: /Needs attention/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("columnheader", { name: /Machine/ })).toHaveAttribute("aria-sort", "ascending");
  });

  it("keeps what needs attention with its count, and says so when nothing does", async () => {
    const user = userEvent.setup();
    show();
    await table();
    const chip = screen.getByRole("button", { name: /Needs attention/ });
    expect(chip).toHaveTextContent("Needs attention2");
    await user.click(chip);
    expect(where()).toBe("/services?show=attention");
    expect(names()).toEqual(["jellyfin", "app"]);
    await user.click(screen.getByRole("button", { name: /All/ }));
    expect(where()).toBe("/services");
  });

  it("opens grouped by domain, and groups by machine or not at all", async () => {
    const user = userEvent.setup();
    show();
    await table();
    const groups = () => screen.getAllByRole("rowgroup").flatMap((g) => g.getAttribute("aria-label") ?? []);
    // The default is not in the address, and its chip is quiet.
    expect(where()).toBe("/services");
    expect(screen.getByRole("combobox", { name: "Group" })).toHaveValue("domain");
    expect(screen.getByRole("combobox", { name: "Group" })).not.toHaveAttribute("data-on");
    expect(groups()).toEqual(["home.example.org", "ops.example.org"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Group" }), "machine");
    expect(where()).toBe("/services?group=machine");
    expect(groups()).toEqual(["dns", "media", "web"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Group" }), "none");
    expect(where()).toBe("/services?group=none");
    expect(groups()).toEqual([]);
    // One list, worst first across every domain.
    expect(names()).toEqual(["jellyfin", "app", "technitium", "traefik"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Group" }), "domain");
    expect(where()).toBe("/services");
  });

  it("adds the technical, uptime and Advanced columns in Advanced", async () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "advanced" }));
    show();
    await table();
    for (const head of ["Workflow", "Latency", "30 days", "Link", "Node"]) expect(screen.getByRole("columnheader", { name: new RegExp(head) })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "postgres" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "traefik" }).closest("[role=row]")).toHaveTextContent("traefik@2.0");
  });

  it("shows Simple's columns only", async () => {
    show();
    await table();
    expect(screen.queryByRole("columnheader", { name: /Workflow/ })).toBeNull();
    expect(screen.getByRole("columnheader", { name: /Machine/ })).toBeInTheDocument();
  });

  it("opens the panel from ?peek=, as a named region beside the list", async () => {
    show("/services?peek=svc-traefik");
    const panel = await screen.findByRole("region", { name: "traefik" });
    expect(within(panel).getByRole("link", { name: "Open as a page" })).toHaveAttribute("href", "/services/svc-traefik");
    expect(screen.getByRole("link", { name: "traefik" })).toHaveAttribute("aria-current", "true");
    // Beside the panel the list keeps its key columns only.
    expect(screen.queryByRole("columnheader", { name: /Machine/ })).toBeNull();
  });

  describe("the names a service's stages set", () => {
    const named = inventoryOf([
      guest("media", [
        service("jellyfin", ["https://jellyfin.home.example.org/"], {
          names: [
            { name: "jellyfin.home.example.org", stage: "dns", url: "https://jellyfin.home.example.org/" },
            { name: "media.lan.example.org", stage: "proxy", url: "https://media.lan.example.org/" },
          ],
        }),
      ]),
    ]);

    it("are left out in Simple", async () => {
      show("/services?peek=svc-jellyfin", named);
      const links = await screen.findByRole("list", { name: "Links of jellyfin" });
      expect(within(links).queryByText(/set by stage/)).toBeNull();
      expect(within(links).queryByText("media.lan.example.org")).toBeNull();
    });

    it("show in Advanced under the link each stands for, or as a row of their own", async () => {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify({ view: "advanced" }));
      show("/services?peek=svc-jellyfin", named);
      const links = await screen.findByRole("list", { name: "Links of jellyfin" });
      const [link, own] = within(links).getAllByRole("listitem");
      expect(link).toHaveTextContent("jellyfin.home.example.org set by stage dns");
      expect(own).toHaveTextContent("media.lan.example.org");
      expect(own).toHaveTextContent("set by stage proxy");
    });
  });

  it("leaves Escape, j and k to a top bar popover open over the list", async () => {
    function BarPopover() {
      const pop = usePopover();
      return (
        <>
          <button type="button" {...triggerProps(pop)}>
            Down
          </button>
          <Popover pop={pop} label="Down now">
            <p>Nothing</p>
          </Popover>
        </>
      );
    }
    const user = userEvent.setup();
    mockApi({ "GET /api/inventory": () => inventory, "GET /api/uptime": () => uptime, "GET /api/variables": () => variables });
    renderAt(
      <>
        <BarPopover />
        <ServicesPage />
        <Where />
      </>,
      { path: "*", route: "/services?peek=svc-jellyfin" },
    );
    expect(await screen.findByRole("region", { name: "jellyfin" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Down" }));
    expect(screen.getByRole("dialog", { name: "Down now" })).toBeInTheDocument();
    await user.keyboard("j");
    await user.keyboard("k");
    expect(where()).toBe("/services?peek=svc-jellyfin");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Down now" })).toBeNull();
    expect(where()).toBe("/services?peek=svc-jellyfin");
    // With the popover gone, the list has its keys again.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(where()).toBe("/services"));
  });

  it("conceals a revealed secret again when the panel moves to another service, by a click or by j and k", async () => {
    const user = userEvent.setup();
    const shared = variable("home/shared/admin_password", ["home/pve01/web/traefik", "home/pve01/web/app"]);
    show("/services?peek=svc-traefik", inventory, {
      "GET /api/variables": () => ({ ...variables, entries: [...variables.entries, shared] }),
      "POST /api/variables/reveal": ({ body }) => ({ values: (body as { keys: string[] }).keys.map((key) => ({ key, value: `clear-${key.split("/").at(-1)}` })) }),
    });
    const traefik = await screen.findByRole("region", { name: "traefik" });
    await user.click(await within(traefik).findByRole("button", { name: "Show Dashboard password" }));
    await user.click(within(traefik).getByRole("button", { name: "Show Admin password" }));
    expect(await within(traefik).findByText("clear-dashboard_password")).toBeInTheDocument();
    expect(within(traefik).getByText("clear-admin_password")).toBeInTheDocument();

    // A click on another row: the credential both use is concealed there.
    await user.click(screen.getByRole("link", { name: "app" }));
    const app = await screen.findByRole("region", { name: "app" });
    expect(within(app).getByRole("button", { name: "Show Admin password" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/^clear-/)).toBeNull();

    // Back with the keyboard: what was shown on traefik is concealed too.
    const order = names();
    const step = order.indexOf("traefik") > order.indexOf("app") ? "j" : "k";
    while (where() !== "/services?peek=svc-traefik") await user.keyboard(step);
    const again = await screen.findByRole("region", { name: "traefik" });
    expect(within(again).getByRole("button", { name: "Show Dashboard password" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/^clear-/)).toBeNull();
  });

  it("opens a row's panel from its name, then j and k follow the list's order and Escape closes it", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(screen.getByRole("link", { name: "jellyfin" }));
    expect(where()).toBe("/services?peek=svc-jellyfin");
    expect(await screen.findByRole("region", { name: "jellyfin" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "jellyfin", level: 2 })).toHaveFocus();
    await user.keyboard("j");
    expect(where()).toBe("/services?peek=svc-app");
    expect(await screen.findByRole("region", { name: "app" })).toBeInTheDocument();
    await user.keyboard("k");
    expect(where()).toBe("/services?peek=svc-jellyfin");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(where()).toBe("/services"));
    expect(screen.queryByRole("region", { name: "jellyfin" })).toBeNull();
    await waitFor(() => expect(screen.getByRole("link", { name: "jellyfin" })).toHaveFocus());
  });

  it("moves focus through the rows with j and k while no panel is open", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.keyboard("j");
    expect(screen.getByRole("link", { name: "jellyfin" })).toHaveFocus();
    await user.keyboard("j");
    expect(screen.getByRole("link", { name: "app" })).toHaveFocus();
    expect(where()).toBe("/services");
  });

  it("opens a row's panel from anywhere on the row but its controls", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(screen.getByRole("link", { name: "traefik" }).closest("[role=row]")!.querySelector("[role=cell]:nth-child(2)")!);
    expect(where()).toBe("/services?peek=svc-traefik");
  });

  it("copies the only credential at once, revealing it through the logged endpoint", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.stubGlobal("isSecureContext", true);
    const { requests } = show("/services", inventory, {
      "POST /api/variables/reveal": () => ({ values: [{ key: "home/pve01/web/traefik/dashboard_password", value: "s3cret" }] }),
    });
    await table();
    await user.click(await screen.findByRole("button", { name: "Copy the dashboard password of traefik" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("s3cret"));
    expect(requests.find((r) => r.method === "POST")!.body).toEqual({ keys: ["home/pve01/web/traefik/dashboard_password"] });
  });

  it("lists the credentials when there are several, each copying its own", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(await screen.findByRole("button", { name: "Credentials of app" }));
    const menu = screen.getByRole("menu", { name: "Credentials of app" });
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Copy api token", "Copy web password"]);
    expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("button", { name: "Credentials of app" })).toHaveFocus();
  });

  it("pins a service from its menu, kept in this browser", async () => {
    const user = userEvent.setup();
    show();
    await table();
    await user.click(screen.getByRole("button", { name: "More for traefik" }));
    await user.click(screen.getByRole("menuitem", { name: "Pin to Home" }));
    expect(JSON.parse(window.localStorage.getItem(PINS_KEY)!)).toEqual(["svc-traefik"]);
    await user.click(screen.getByRole("button", { name: "More for traefik" }));
    expect(screen.getByRole("menuitem", { name: "Unpin from Home" })).toBeInTheDocument();
  });

  it("deploys from a row's menu and goes to the run", async () => {
    const user = userEvent.setup();
    const { requests } = show("/services", inventory, {
      "POST /api/services/svc-traefik/deploy": () => ({ runId: "run-9" }),
      "GET /api/services/svc-traefik/change": () => new Response(null, { status: 404 }),
    });
    await table();
    await user.click(screen.getByRole("button", { name: "More for traefik" }));
    await user.click(screen.getByRole("menuitem", { name: "Deploy" }));
    await waitFor(() => expect(requests.some((r) => r.path === "/api/services/svc-traefik/deploy")).toBe(true));
    await waitFor(() => expect(where()).toBe("/runs/run-9"));
  });

  it("opens a link that a browser can open, and none for a tcp:// link", async () => {
    show();
    await table();
    expect(screen.getByRole("link", { name: "Open traefik.home.example.org" })).toHaveAttribute("href", "https://traefik.home.example.org/dashboard/");
    expect(screen.queryByRole("link", { name: /Open dns.ops.example.org/ })).toBeNull();
  });

  it("shows the icon Octopushy serves, else the service's letter", async () => {
    show();
    await table();
    const row = screen.getByRole("link", { name: "traefik" }).closest("[role=row]")!;
    const img = row.querySelector("img")!;
    expect(img).toHaveAttribute("src", "/api/icons/traefik.svg");
    act(() => {
      fireEvent.error(img);
    });
    expect(row.querySelector("img")).toBeNull();
    expect(row).toHaveTextContent(/^T/);
  });

  it("says when there are no services", async () => {
    show("/services", inventoryOf([guest("web", [])]));
    expect(await screen.findByText(/No services yet/)).toBeInTheDocument();
  });
});
