import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Variable, VariableVersion, Variables } from "../api/types";
import { PREFS_KEY } from "../lib/viewPrefs";
import { guest, inventoryOf, service } from "../test/inventory";
import { clientHolds, mockApi, renderAt, type RecordedRequest } from "../test/utils";
import { VaultPage } from "./VaultPage";
import { searchGroups, vaultGroups } from "./vault/groups";

const variable = (key: string, usedBy: string[], extra: Partial<Variable> = {}): Variable => ({
  key, visibility: "secret", description: null, version: 2, updatedAt: "2026-11-01T00:00:00Z", value: null, usedBy, latestVersion: 2,
  revoked: false, lines: 1, newerVersion: null, purgeExcluded: false, mustBePlain: false, ...extra,
});

// app runs on the machine web; web's own key, a key nothing uses, an env file, a plain value, and the server's own keys.
const inventory = inventoryOf([guest("web", [service("app", ["https://app.home.example.org/"])])]);
const app = "home/pve01/web/app";
const store = (): Variables => ({
  entries: [
    variable("apps/app/db_password", [app]),
    variable("apps/app/compose_env", [app], { lines: 2, newerVersion: 3, latestVersion: 3 }),
    variable("machines/web/ssh-key", ["home/pve01/web"]),
    variable("old/token", []),
    variable("apps/app/public_url", [app], { visibility: "plain", value: "https://app.example.org" }),
    variable("system/agent-ca/private-key", [app]),
  ],
  missing: [
    { key: "apps/app/smtp_password", usedBy: [app], mustBePlain: false },
    { key: "system/hidden", usedBy: [app], mustBePlain: false },
  ],
  system: [{ key: "system/agent-ca/certificate", visibility: "plain", updatedAt: "2026-11-01T00:00:00Z" }],
});
const values: Record<string, string> = {
  "apps/app/db_password": "s3cret-db",
  "apps/app/compose_env": "DB_USER=app\nDB_PASS=p4ss",
  "machines/web/ssh-key": "ssh-ed25519 AAAA",
  "old/token": "tok-1",
};
const versions: VariableVersion[] = [
  { version: 3, status: "candidate", createdAt: "2026-11-02T00:00:00Z", activatedAt: null, activatedBy: null, activationNote: null, revokedAt: null, revokedBy: null, revocationNote: null, usedBy: [] },
  { version: 2, status: "active", createdAt: "2026-11-01T00:00:00Z", activatedAt: "2026-11-01T00:00:00Z", activatedBy: "ops", activationNote: null, revokedAt: null, revokedBy: null, revocationNote: null, usedBy: [] },
  { version: 1, status: "previous", createdAt: "2026-10-01T00:00:00Z", activatedAt: "2026-10-01T00:00:00Z", activatedBy: "ops", activationNote: null, revokedAt: null, revokedBy: null, revocationNote: null, usedBy: [] },
];

function Where() {
  const location = useLocation();
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>;
}
const where = () => decodeURIComponent(screen.getByTestId("where").textContent ?? "");

function show(route = "/vault", view: "simple" | "advanced" = "simple") {
  window.localStorage.setItem(PREFS_KEY, JSON.stringify({ view }));
  const api = mockApi({
    "GET /api/variables": () => store(),
    "GET /api/inventory": () => inventory,
    "GET /api/variables/versions": () => versions,
    "POST /api/variables/reveal": ({ body }) => ({ values: (body as { keys: string[] }).keys.map((k) => ({ key: k, value: values[k] ?? null })) }),
    "POST /api/variables/revoke": () => ({}),
    "PUT /api/variables": () => ({ key: "apps/app/db_password", version: 3 }),
  });
  const rendered = renderAt(
    <>
      <VaultPage />
      <Where />
    </>,
    { path: "/vault", route },
  );
  return { ...api, ...rendered };
}

const group = (name: string) => screen.findByRole("region", { name });
const reveals = (requests: RecordedRequest[]) => requests.filter((r) => r.method === "POST" && r.path === "/api/variables/reveal");

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("vaultGroups", () => {
  it("puts each credential under the service, machine and node that use it, then what nothing uses, never a system/ key or a plain value", () => {
    const groups = vaultGroups(store(), inventory);
    expect(groups.map((g) => [g.owner?.kind ?? "unused", g.name, g.credentials.map((c) => c.key)])).toEqual([
      ["service", "app", ["apps/app/compose_env", "apps/app/db_password", "apps/app/smtp_password"]],
      ["machine", "web", ["machines/web/ssh-key"]],
      ["unused", "Not used", ["old/token"]],
    ]);
  });

  it("keeps an address the inventory does not know, under its own name", () => {
    const groups = vaultGroups({ entries: [variable("x/y", ["lab/gone"])], missing: [], system: [] }, inventory);
    expect(groups.map((g) => [g.owner?.kind, g.name])).toEqual([["other", "lab/gone"]]);
  });

  it("searches by service, by its machine and by key, never by value", () => {
    const groups = vaultGroups(store(), inventory);
    const keys = (q: string) => searchGroups(groups, q).flatMap((g) => g.credentials.map((c) => `${g.name}:${c.key}`));
    expect(keys("APP")).toContain("app:apps/app/db_password");
    // web names app's machine and the machine itself.
    expect(keys("web")).toEqual(expect.arrayContaining(["app:apps/app/db_password", "web:machines/web/ssh-key"]));
    expect(keys("ssh")).toEqual(["web:machines/web/ssh-key"]);
    expect(keys("s3cret")).toEqual([]);
  });
});

describe("Vault", () => {
  it("names each group and shows no path in Simple", async () => {
    show();
    const appGroup = await group("app");
    expect(within(appGroup).getByRole("link", { name: "DB password" })).toBeInTheDocument();
    expect(within(appGroup).getByRole("link", { name: "app" })).toHaveAttribute("href", "/services?peek=svc-app");
    expect(await group("web")).toBeInTheDocument();
    expect(await group("Not used")).toBeInTheDocument();
    expect(screen.queryByText("apps/app/db_password")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Vault" })).not.toBeInTheDocument();
    // The server's own keys and plain values are nowhere.
    expect(document.body.textContent).not.toMatch(/system\/|Private key|Hidden|Public url/);
  });

  it("adds the key path, version numbers and the Keys tab in Advanced", async () => {
    show("/vault", "advanced");
    const appGroup = await group("app");
    expect(within(appGroup).getByText("apps/app/db_password")).toBeInTheDocument();
    expect(within(appGroup).getAllByText("· v2").length).toBeGreaterThan(0);
    const tabs = screen.getByRole("navigation", { name: "Vault" });
    expect(within(tabs).getByRole("link", { name: "Keys" })).toHaveAttribute("href", "/vault?tab=keys");
  });

  it("filters the groups as one types, and drops a value a search hides", async () => {
    const user = userEvent.setup();
    show();
    const appGroup = await group("app");
    await user.click(within(appGroup).getByRole("button", { name: "Show DB password of app" }));
    expect(await within(appGroup).findByText("s3cret-db")).toBeInTheDocument();

    await user.type(screen.getByRole("searchbox", { name: "Search credentials" }), "ssh");
    expect(screen.queryByRole("region", { name: "app" })).not.toBeInTheDocument();
    expect(await group("web")).toBeInTheDocument();
    expect(screen.queryByText("s3cret-db")).not.toBeInTheDocument();

    await user.clear(screen.getByRole("searchbox", { name: "Search credentials" }));
    expect(await group("app")).toBeInTheDocument();
    expect(screen.queryByText("s3cret-db")).not.toBeInTheDocument();
    expect(where()).toBe("/vault");
  });

  it("shows a value in place and hides it again, announcing both, without keeping it in the query or mutation cache", async () => {
    const user = userEvent.setup();
    const { requests, client } = show();
    const appGroup = await group("app");
    await user.click(within(appGroup).getByRole("button", { name: "Show DB password of app" }));
    expect(await within(appGroup).findByText("s3cret-db")).toBeInTheDocument();
    expect(reveals(requests).at(-1)?.body).toEqual({ keys: ["apps/app/db_password"] });
    expect(screen.getByText("Showing DB password")).toBeInTheDocument();
    expect(clientHolds(client)).not.toContain("s3cret-db");

    await user.click(within(appGroup).getByRole("button", { name: "Hide DB password of app" }));
    expect(within(appGroup).queryByText("s3cret-db")).not.toBeInTheDocument();
    expect(screen.getByText("DB password hidden")).toBeInTheDocument();
    expect(clientHolds(client)).not.toContain("s3cret-db");
  });

  it("copies in one press without showing the value, and says so", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.stubGlobal("isSecureContext", true);
    const { client } = show();
    const appGroup = await group("app");
    await user.click(within(appGroup).getByRole("button", { name: "Copy DB password of app" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("s3cret-db"));
    expect(await screen.findByText("Copied DB password of app to the clipboard")).toBeInTheDocument();
    expect(within(appGroup).getByRole("button", { name: "Copied DB password of app" })).toBeInTheDocument();
    expect(screen.queryByText("s3cret-db")).not.toBeInTheDocument();
    expect(clientHolds(client)).not.toContain("s3cret-db");
  });

  it("splits a revealed env file into one row per key, each with its own Copy and Show", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.stubGlobal("isSecureContext", true);
    show();
    const appGroup = await group("app");
    // Before a reveal nothing says which keys it holds.
    expect(within(appGroup).queryByText("DB_USER")).not.toBeInTheDocument();
    await user.click(within(appGroup).getByRole("button", { name: "Show Compose env of app" }));
    const keys = await within(appGroup).findByRole("list", { name: "Keys of Compose env" });
    expect(within(keys).getAllByRole("listitem").map((li) => li.querySelector(".venv__name")?.textContent)).toEqual(["DB_USER", "DB_PASS"]);
    expect(within(keys).queryByText("p4ss")).not.toBeInTheDocument();

    await user.click(within(keys).getByRole("button", { name: "Show DB_PASS of Compose env" }));
    expect(within(keys).getByText("p4ss")).toBeInTheDocument();
    await user.click(within(keys).getByRole("button", { name: "Copy DB_USER of Compose env" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("app"));

    await user.click(within(appGroup).getByRole("button", { name: "Hide Compose env of app" }));
    expect(within(appGroup).queryByRole("list", { name: "Keys of Compose env" })).not.toBeInTheDocument();
    expect(screen.queryByText("p4ss")).not.toBeInTheDocument();
  });

  it("flags a key referenced and not set with Set, which opens its Set form", async () => {
    const user = userEvent.setup();
    show();
    const appGroup = await group("app");
    const row = within(appGroup).getByRole("link", { name: "SMTP password" }).closest("li")!;
    expect(within(row).getByText("Not set")).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /Copy/ })).not.toBeInTheDocument();
    await user.click(within(row).getByRole("link", { name: "Set SMTP password of app" }));
    expect(where()).toBe("/vault?peek=apps/app/smtp_password");
    const panel = await screen.findByRole("region", { name: "SMTP password" });
    expect(within(panel).getByLabelText("Key")).toHaveValue("apps/app/smtp_password");
    expect(within(panel).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("marks a candidate version waiting", async () => {
    show();
    const row = (await within(await group("app")).findByRole("link", { name: "Compose env" })).closest("li")!;
    expect(within(row).getByText("New version waiting")).toBeInTheDocument();
  });
});

describe("A credential's panel", () => {
  it("lists what uses it, each opening its own panel, and its versions", async () => {
    show("/vault?peek=apps/app/db_password");
    const panel = await screen.findByRole("region", { name: "DB password" });
    const used = within(panel).getByRole("region", { name: "Used by" });
    expect(within(used).getByRole("link", { name: /app/ })).toHaveAttribute("href", "/services?peek=svc-app");
    expect(await within(panel).findByRole("list", { name: "Versions of apps/app/db_password" })).toBeInTheDocument();
  });

  it("opens the panel from a row and closes it with Escape, back on the row", async () => {
    const user = userEvent.setup();
    show();
    const link = within(await group("web")).getByRole("link", { name: "SSH key" });
    await user.click(link);
    expect(where()).toBe("/vault?peek=machines/web/ssh-key");
    const panel = await screen.findByRole("region", { name: "SSH key" });
    expect(within(within(panel).getByRole("region", { name: "Used by" })).getByRole("link", { name: /web/ })).toHaveAttribute("href", "/machines?peek=guest-web");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "SSH key" })).not.toBeInTheDocument());
    expect(within(await group("web")).getByRole("link", { name: "SSH key" })).toHaveFocus();
  });

  it("opens the existing revoke form, naming what gets the change", async () => {
    const user = userEvent.setup();
    const { requests } = show("/vault?peek=apps/app/db_password");
    const panel = await screen.findByRole("region", { name: "DB password" });
    await user.click(within(panel).getByRole("button", { name: "Revoke DB password, v2" }));
    expect(await within(panel).findByText(/app \(service\) cannot be given this version on its next deploy/)).toBeInTheDocument();
    await user.type(within(panel).getByRole("textbox", { name: "Reason for revoking" }), "Leaked");
    await user.click(within(panel).getByRole("button", { name: "Revoke v2" }));
    await waitFor(() => expect(requests.find((r) => r.path === "/api/variables/revoke")?.body).toEqual({ key: "apps/app/db_password", version: 2, reason: "Leaked" }));
  });

  it("makes the waiting candidate active through the existing form, naming what gets it", async () => {
    const user = userEvent.setup();
    show("/vault?peek=apps/app/compose_env");
    const panel = await screen.findByRole("region", { name: "Compose env" });
    await user.click(within(panel).getByRole("button", { name: "Make it active" }));
    expect(await within(panel).findByText(/app \(service\) gets it on its next deploy/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Make v3 active" })).toBeInTheDocument();
  });

  it("updates through the existing editor, saving a new active version", async () => {
    const user = userEvent.setup();
    const { requests } = show("/vault?peek=apps/app/db_password");
    const panel = await screen.findByRole("region", { name: "DB password" });
    await user.click(within(panel).getByRole("button", { name: "Update" }));
    await user.type(within(panel).getByLabelText("Value"), "n3w");
    await user.click(within(panel).getByRole("button", { name: "Save and make active" }));
    await waitFor(() => expect(requests.find((r) => r.method === "PUT")?.body).toMatchObject({ key: "apps/app/db_password", value: "n3w", expectedCurrentVersion: 2 }));
  });

  it("asks before closing the panel, moving with j or opening another row drops an edit not saved", async () => {
    const user = userEvent.setup();
    show("/vault?peek=apps/app/db_password");
    const panel = await screen.findByRole("region", { name: "DB password" });
    await user.click(within(panel).getByRole("button", { name: "Update" }));
    await user.type(within(panel).getByLabelText("Value"), "n3w");

    // Close asks; Keep as is keeps the panel and the text.
    await user.click(within(panel).getByRole("button", { name: "Close" }));
    const ask = await screen.findByRole("dialog", { name: "Drop the changes?" });
    await user.click(within(ask).getByRole("button", { name: "Keep as is" }));
    expect(where()).toContain("peek=apps/app/db_password");
    expect(within(screen.getByRole("region", { name: "DB password" })).getByLabelText("Value")).toHaveValue("n3w");

    // j from the panel asks too; another row's link as well.
    within(screen.getByRole("region", { name: "DB password" })).getByRole("button", { name: "Close" }).focus();
    await user.keyboard("j");
    await user.click(within(await screen.findByRole("dialog", { name: "Drop the changes?" })).getByRole("button", { name: "Keep as is" }));
    expect(where()).toContain("peek=apps/app/db_password");
    await user.click(screen.getByRole("link", { name: "SSH key" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Drop the changes?" })).getByRole("button", { name: "Drop them" }));
    await waitFor(() => expect(where()).toContain("peek=machines/web/ssh-key"));
    expect(await screen.findByRole("region", { name: "SSH key" })).toBeInTheDocument();

    // Nothing typed: nothing to ask.
    await user.click(within(screen.getByRole("region", { name: "SSH key" })).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Drop the changes?" })).toBeNull();
    await waitFor(() => expect(where()).not.toContain("peek="));
  });

  it("modifies from the revealed value", async () => {
    const user = userEvent.setup();
    show("/vault?peek=apps/app/db_password");
    const panel = await screen.findByRole("region", { name: "DB password" });
    await user.click(within(panel).getByRole("button", { name: "Modify" }));
    expect(await within(panel).findByLabelText("Value")).toHaveValue("s3cret-db");
  });
});

describe("Keys", () => {
  it.each(["simple", "advanced"] as const)("opens a linked key in its entry pane in %s", async (view) => {
    show("/vault?key=apps/app/db_password", view);
    const pane = await screen.findByRole("region", { name: "Selected entry" });
    expect(within(pane).getByRole("heading", { name: "db_password" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Vault" })).toBeInTheDocument();
    if (view === "advanced") expect(within(screen.getByRole("navigation", { name: "Vault" })).getByRole("link", { name: "Keys" })).toHaveAttribute("aria-current", "page");
    else expect(screen.getByRole("link", { name: "All credentials" })).toHaveAttribute("href", "/vault");
  });

  it.each(["simple", "advanced"] as const)("opens a linked folder in %s", async (view) => {
    show("/vault?folder=apps/app", view);
    expect(await screen.findByRole("region", { name: "Variable store entries" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Folder" })).toHaveTextContent("app");
  });

  it("shows the store's tree, plain values among them, from the Keys tab", async () => {
    const user = userEvent.setup();
    show("/vault", "advanced");
    await group("app");
    await user.click(screen.getByRole("link", { name: "Keys" }));
    expect(where()).toBe("/vault?tab=keys");
    expect(await screen.findByRole("navigation", { name: "Folders" })).toBeInTheDocument();
    expect(screen.queryByText(/^system$/)).not.toBeInTheDocument();
  });
});
