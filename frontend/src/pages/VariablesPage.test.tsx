import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import type { Variable, VariableVersion } from "../api/types";
import { mockApi, problem, renderAt } from "../test/utils";
import { VariablesPage } from "./VariablesPage";

const key = "proxmox/site-a/api-token";
const createdAt = "2026-10-20T12:00:00Z";
const viewStorageKey = "octopushy.variables.view";

function entry(overrides: Partial<Variable> = {}): Variable {
  const version = overrides.version ?? 3;
  const latestVersion = overrides.latestVersion ?? 4;
  return {
    key,
    visibility: "secret",
    description: "API credential",
    version,
    latestVersion,
    revoked: false,
    updatedAt: createdAt,
    value: null,
    usedBy: ["recipe/site-a"],
    lines: 1,
    newerVersion: latestVersion > version ? latestVersion : null,
    purgeExcluded: false,
    mustBePlain: false,
    ...overrides,
  };
}

function version(number: number, status: string, overrides: Partial<VariableVersion> = {}): VariableVersion {
  return {
    version: number,
    status,
    createdAt,
    activatedAt: status === "active" || status === "previous" ? createdAt : null,
    activatedBy: status === "active" || status === "previous" ? "alice" : null,
    activationNote: status === "active" || status === "previous" ? "Checked the provider API" : null,
    revokedAt: status === "revoked" ? createdAt : null,
    revokedBy: status === "revoked" ? "bob" : null,
    revocationNote: status === "revoked" ? "Retired credential" : null,
    usedBy: number === 3 ? ["run/example/step"] : [],
    ...overrides,
  };
}

function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}

const head = (actions: ReactNode) => <header>{actions}</header>;

function renderPage(route = "/vault") {
  return renderAt(
    <>
      <VariablesPage head={head} />
      <Address />
    </>,
    { path: "/vault", route },
  );
}

const address = () => decodeURIComponent(screen.getByTestId("address").textContent ?? "");
const list = () => screen.findByRole("region", { name: "Variable store entries" });
const pane = () => screen.findByRole("region", { name: "Selected entry" });
const tree = () => screen.getByRole("navigation", { name: "Folders" });
const revealOf = (values: Record<string, string | null>) => ({ body }: { body: unknown }) => ({
  values: (body as { keys: string[] }).keys.map((k) => ({ key: k, value: values[k] ?? null })),
});
const opened = (k: string) => `/vault?key=${encodeURIComponent(k)}`;

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("VariablesPage entry pane", () => {
  const store = (current = entry()) => ({ entries: [current, entry({ key: "proxmox/site-b/api-token", version: 1, latestVersion: 1 })], missing: [], system: [] });

  it("opens the entry named in the address, with nothing open without one", async () => {
    mockApi({ "GET /api/variables": () => store() });
    const { unmount } = renderPage();
    expect(await screen.findByText("No entry open")).toBeInTheDocument();
    unmount();

    renderPage(opened(key));
    const selected = await pane();
    expect(within(selected).getByRole("heading", { name: "api-token" })).toBeInTheDocument();
    expect(within(selected).getByText("proxmox/site-a/")).toBeInTheDocument();
    expect(within(selected).getByText("v3 active")).toBeInTheDocument();
    expect(within(selected).getByText("Newer v4")).toBeInTheDocument();
  });

  it("replaces a host key stored as a secret with a plain value, against the version it showed", async () => {
    const user = userEvent.setup();
    let plain = false;
    const { requests } = mockApi({
      "GET /api/variables": () =>
        store(plain ? entry({ visibility: "plain", value: "ssh-ed25519 AAAA", version: 5, latestVersion: 5 }) : entry({ mustBePlain: true })),
      "POST /api/variables/make-plain": () => {
        plain = true;
      },
    });
    renderPage(opened(key));
    const selected = await pane();
    expect(within(selected).getByText("A host key stored as a secret")).toBeInTheDocument();
    expect(selected).toHaveTextContent("Runs refuse a host key stored as a secret");
    await user.click(within(selected).getByRole("button", { name: "Make plain" }));

    const dialog = screen.getByRole("dialog", { name: `Make ${key} plain?` });
    expect(dialog).toHaveTextContent("Every version of it is deleted");
    expect(dialog).toHaveTextContent("saved as the next version");
    const confirm = within(dialog).getByRole("button", { name: "Make plain" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Plain value"), "ssh-ed25519 AAAA");
    await user.type(within(dialog).getByLabelText("Note, optional"), "Host keys are public");
    await user.click(confirm);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(requests.find((r) => r.path.endsWith("/make-plain"))?.body).toEqual({
      key,
      value: "ssh-ed25519 AAAA",
      expectedCurrentVersion: 3,
      note: "Host keys are public",
    });
    expect(await within(selected).findByText("Plain")).toBeInTheDocument();
    expect(within(selected).queryByText("A host key stored as a secret")).not.toBeInTheDocument();
  });

  it("keeps the version the Make plain dialog opened at when another one becomes active meanwhile", async () => {
    const user = userEvent.setup();
    let activated = false;
    const { requests } = mockApi({
      "GET /api/variables": () => store(entry(activated ? { version: 4, latestVersion: 4 } : {})),
      "POST /api/variables/make-plain": () => {
        activated = true;
        return problem(409, "The active version changed. Refresh and review before saving.");
      },
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    await user.click(within(selected).getByRole("button", { name: "Make plain" }));
    const dialog = screen.getByRole("dialog", { name: `Make ${key} plain?` });
    await user.type(within(dialog).getByLabelText("Plain value"), "public");
    await user.click(within(dialog).getByRole("button", { name: "Make plain" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The active version changed");
    await waitFor(() => expect(within(selected).getByText("v4 active")).toBeInTheDocument());

    await user.click(within(dialog).getByRole("button", { name: "Make plain" }));
    await waitFor(() => expect(requests.filter((r) => r.path.endsWith("/make-plain"))).toHaveLength(2));
    expect(requests.filter((r) => r.path.endsWith("/make-plain")).map((r) => (r.body as { expectedCurrentVersion: number }).expectedCurrentVersion)).toEqual([3, 3]);
  });

  it("offers Make plain for any secret from its details", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage(opened(key));
    const selected = await pane();
    expect(within(selected).queryByText("A host key stored as a secret")).not.toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    await user.click(within(selected).getByRole("button", { name: "Make plain" }));
    expect(screen.getByRole("dialog", { name: `Make ${key} plain?` })).toBeInTheDocument();
  });

  it("does not call a revoked version after the active one newer, in the list or the entry", async () => {
    mockApi({ "GET /api/variables": () => store(entry({ latestVersion: 4, newerVersion: null })) });
    renderPage(opened(key));
    const selected = await pane();
    expect(within(selected).getByText("v3 active")).toBeInTheDocument();
    expect(screen.queryByText(/Newer v/)).not.toBeInTheDocument();
    expect(within(selected).queryByText(/is newer and not active/)).not.toBeInTheDocument();
  });

  it("modifies a secret from its revealed value and saves it active with the note and the expected version", async () => {
    const user = userEvent.setup();
    let saved = false;
    const { requests } = mockApi({
      "GET /api/variables": () => store(entry(saved ? { version: 5, latestVersion: 5 } : {})),
      "POST /api/variables/reveal": revealOf({ [key]: "old-token" }),
      "PUT /api/variables": () => {
        saved = true;
      },
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Modify" }));

    const box = await within(selected).findByLabelText("Value");
    expect(box).toHaveValue("old-token");
    expect(requests.filter((r) => r.path.endsWith("/reveal")).map((r) => r.body)).toEqual([{ keys: [key] }]);
    expect(within(selected).getByRole("button", { name: "Save and make active" })).toBeDisabled();
    expect(within(selected).getByText("Nothing is changed yet.")).toBeInTheDocument();
    expect(within(selected).getByText(/Saved as v5 and active right away/)).toHaveTextContent("get a setup run");

    await user.clear(box);
    await user.type(box, "new-token");
    expect(within(selected).getByText("1 line changed.")).toBeInTheDocument();
    await user.type(within(selected).getByLabelText("Note, optional"), "Rotated after the audit");
    await user.click(within(selected).getByRole("button", { name: "Save and make active" }));

    await waitFor(() => expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
      key,
      value: "new-token",
      visibility: "secret",
      description: "API credential",
      note: "Rotated after the audit",
      expectedCurrentVersion: 3,
    }));
    await waitFor(() => expect(within(selected).queryByLabelText("Value")).not.toBeInTheDocument());
    expect(address()).toBe(`?key=${key}`);
    expect(await within(selected).findByText("v5 active")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("new-token");
    expect(document.body).not.toHaveTextContent("old-token");
  });

  it("shows the server's message when another version became active meanwhile, and refreshes", async () => {
    const user = userEvent.setup();
    let loads = 0;
    mockApi({
      "GET /api/variables": () => {
        loads += 1;
        return store();
      },
      "PUT /api/variables": () => problem(409, "v4 became active meanwhile."),
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Update" }));
    await user.type(within(selected).getByLabelText("Value"), "replacement");
    await user.click(within(selected).getByRole("button", { name: "Save and make active" }));

    const alert = await within(selected).findByRole("alert");
    expect(alert).toHaveTextContent("v4 became active meanwhile.");
    expect(alert).not.toHaveTextContent("replacement");
    const before = loads;
    await user.click(within(alert).getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(loads).toBeGreaterThan(before));
    expect(within(selected).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(selected).getByLabelText("Value")).toHaveValue("replacement");
  });

  it("keeps the version an edit started from when the entry is refetched, until the draft is continued on purpose", async () => {
    const user = userEvent.setup();
    let active = 3;
    const { requests } = mockApi({
      "GET /api/variables": () => store(entry({ version: active, latestVersion: 4 })),
      "PUT /api/variables": ({ body }) => {
        // Someone else makes v4 active while the draft is open; saving the description then refetches the entry.
        if ((body as { value: string | null }).value === null) active = 4;
      },
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Update" }));
    await user.type(within(selected).getByLabelText("Value"), "replacement");
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    await user.click(within(selected).getByRole("button", { name: "Edit the description" }));
    await user.click(within(selected).getByRole("button", { name: "Save" }));
    expect(await within(selected).findByText("v4 active")).toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Value" }));

    const alert = within(selected).getByRole("alert");
    expect(alert).toHaveTextContent("v4 became active while you were editing.");
    expect(alert).toHaveTextContent("Your draft started from v3");
    expect(within(selected).getByRole("button", { name: "Save and make active" })).toBeDisabled();
    expect(within(selected).getByLabelText("Value")).toHaveValue("replacement");

    await user.click(within(alert).getByRole("button", { name: "Continue from v4" }));
    expect(within(selected).queryByRole("alert")).not.toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Save and make active" }));
    await waitFor(() => expect(requests.filter((r) => r.method === "PUT").at(-1)?.body).toMatchObject({ value: "replacement", expectedCurrentVersion: 4 }));
  });

  it("does not let a second click save over the version a refused save ran into", async () => {
    const user = userEvent.setup();
    let active = 3;
    const { requests } = mockApi({
      "GET /api/variables": () => store(entry({ version: active, latestVersion: 4 })),
      "PUT /api/variables": () => {
        active = 4;
        return problem(409, "The active version changed. Refresh and review before saving.");
      },
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Update" }));
    await user.type(within(selected).getByLabelText("Value"), "replacement");
    await user.click(within(selected).getByRole("button", { name: "Save and make active" }));

    expect(await within(selected).findByRole("button", { name: "Continue from v4" })).toBeInTheDocument();
    expect(within(selected).getByRole("alert")).toHaveTextContent("The active version changed. Refresh and review before saving.");
    expect(within(selected).getByRole("button", { name: "Save and make active" })).toBeDisabled();
    expect(requests.filter((r) => r.method === "PUT").map((r) => (r.body as { expectedCurrentVersion: number }).expectedCurrentVersion)).toEqual([3]);
  });

  it("asks before a link outside the page or a reload drops the changes", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderAt(
      <>
        <Link to="/vault?folder=elsewhere">Elsewhere</Link>
        <VariablesPage head={head} />
        <Address />
      </>,
      { path: "/vault", route: opened(key) },
    );
    const selected = await pane();
    const reload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await user.click(within(selected).getByRole("button", { name: "Update" }));
    expect(reload()).toBe(false);
    await user.type(within(selected).getByLabelText("Value"), "unsaved");
    expect(reload()).toBe(true);

    await user.click(screen.getByRole("link", { name: "Elsewhere" }));
    let dialog = screen.getByRole("dialog", { name: "Drop the changes?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep as is" }));
    expect(address()).toBe(`?key=${key}`);

    await user.click(screen.getByRole("link", { name: "Elsewhere" }));
    dialog = screen.getByRole("dialog", { name: "Drop the changes?" });
    await user.click(within(dialog).getByRole("button", { name: "Drop them" }));
    expect(address()).toBe("?folder=elsewhere");
    expect(reload()).toBe(false);
  });

  it("asks before leaving an editor with changes, and stays when told to", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    window.localStorage.setItem(viewStorageKey, "all");
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Update" }));
    await user.type(within(selected).getByLabelText("Value"), "unsaved");

    const other = within(await list()).getByRole("link", { name: /site-b/ });
    await user.click(other);
    let dialog = screen.getByRole("dialog", { name: "Drop the changes?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep as is" }));
    expect(address()).toBe(`?key=${key}`);
    expect(within(selected).getByLabelText("Value")).toHaveValue("unsaved");

    await user.click(within(selected).getByRole("button", { name: "Close the entry" }));
    dialog = screen.getByRole("dialog", { name: "Drop the changes?" });
    await user.click(within(dialog).getByRole("button", { name: "Drop them" }));
    expect(address()).toBe("");
    expect(await screen.findByText("No entry open")).toBeInTheDocument();
  });

  it("leaves an editor without changes at once", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    window.localStorage.setItem(viewStorageKey, "all");
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Update" }));
    await user.click(within(await list()).getByRole("link", { name: /site-b/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(address()).toBe("?key=proxmox/site-b/api-token");
  });

  it("saves a replacement as a candidate without changing the active version", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/variables": () => store(),
      "POST /api/variables/candidates": () => ({ version: 5 }),
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Update" }));
    await user.type(within(selected).getByLabelText("Value"), "candidate-value");
    await user.click(within(selected).getByRole("button", { name: "Save as a candidate" }));

    expect(await within(selected).findByText(/Saved as v5, a candidate/)).toBeInTheDocument();
    expect(requests.find((r) => r.path.endsWith("/candidates"))?.body).toEqual({ key, value: "candidate-value", description: "API credential" });
    expect(requests.some((r) => r.method === "PUT")).toBe(false);
    expect(document.body).not.toHaveTextContent("candidate-value");
  });

  it("never echoes a rejected value in errors", async () => {
    const user = userEvent.setup();
    const credential = "do-not-echo-this-credential";
    mockApi({
      "GET /api/variables": () => store(),
      "PUT /api/variables": () => problem(400, `Rejected ${credential}`),
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Update" }));
    await user.type(within(selected).getByLabelText("Value"), credential);
    await user.click(within(selected).getByRole("button", { name: "Save and make active" }));
    const alert = await within(selected).findByRole("alert");
    expect(alert).toHaveTextContent("The value could not be saved.");
    expect(alert).not.toHaveTextContent(credential);
  });

  it("modifies a plain value without revealing anything", async () => {
    const user = userEvent.setup();
    const plain = entry({ key: "region", visibility: "plain", value: "eu-west", version: 1, latestVersion: 1 });
    const { requests } = mockApi({ "GET /api/variables": () => ({ entries: [plain], missing: [], system: [] }), "PUT /api/variables": () => undefined });
    renderPage(opened("region"));
    const selected = await pane();
    expect(within(selected).queryByRole("button", { name: "Versions" })).not.toBeInTheDocument();
    expect(within(selected).queryByRole("button", { name: "Update" })).not.toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Modify" }));
    const box = within(selected).getByLabelText("Value");
    await user.clear(box);
    await user.type(box, "eu-central");
    await user.click(within(selected).getByRole("button", { name: "Save and make active" }));
    await waitFor(() => expect(requests.find((r) => r.method === "PUT")?.body).toMatchObject({ key: "region", value: "eu-central", visibility: "plain", expectedCurrentVersion: 1 }));
    expect(requests.some((r) => r.path.endsWith("/reveal"))).toBe(false);
  });

  it("reports what changed in an env file and warns about its problems", async () => {
    const user = userEvent.setup();
    const env = "PORT=3000\nSMTP_PASSWORD=old";
    mockApi({
      "GET /api/variables": () => store(entry({ lines: 2 })),
      "POST /api/variables/reveal": revealOf({ [key]: env }),
    });
    renderPage(opened(key));
    const selected = await pane();
    expect(within(selected).getByText("Concealed. 2 lines.")).toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Modify" }));
    const box = await within(selected).findByLabelText("Value");
    expect(within(selected).getByText("Reads as .env with 2 variables, no problems.")).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "PORT=3000{Enter}SMTP_PASSWORD=new{Enter}SMTP_PORT=587{Enter}oops");
    expect(within(selected).getByText("SMTP_PASSWORD changed, SMTP_PORT added.")).toBeInTheDocument();
    expect(within(selected).getByText("Line 4: there is no = between the name and the value")).toBeInTheDocument();
    expect(within(selected).getByRole("button", { name: "Save and make active" })).toBeEnabled();
  });

  it("excludes a secret from purge from its details, and includes it again", async () => {
    const user = userEvent.setup();
    let excluded = false;
    const { requests } = mockApi({
      "GET /api/variables": () => store(entry({ purgeExcluded: excluded })),
      "POST /api/variables/purge-exclusion": ({ body }) => {
        excluded = (body as { excluded: boolean }).excluded;
      },
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    expect(within(selected).getByText("A purge may delete it once nothing uses it.")).toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Exclude" }));
    expect(await within(selected).findByText("Excluded. No purge deletes it.")).toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Include again" }));
    expect(await within(selected).findByText("A purge may delete it once nothing uses it.")).toBeInTheDocument();
    expect(requests.filter((r) => r.path === "/api/variables/purge-exclusion").map((r) => r.body)).toEqual([
      { key, excluded: true },
      { key, excluded: false },
    ]);
  });

  it("edits the description without sending a value", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({ "GET /api/variables": () => store(), "PUT /api/variables": () => undefined });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    expect(within(selected).getByText("recipe/site-a")).toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Edit the description" }));
    const field = within(selected).getByRole("textbox", { name: "Description" });
    await user.clear(field);
    await user.type(field, "Updated description");
    await user.click(within(selected).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
      key,
      value: null,
      visibility: null,
      description: "Updated description",
    }));
  });
});

describe("VariablesPage versions", () => {
  const variables = (current = entry()) => ({ entries: [current], missing: [], system: [] });

  async function openVersions(user: ReturnType<typeof userEvent.setup>) {
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Versions" }));
    return selected;
  }

  it("makes a candidate active with an optional note, against the active version", async () => {
    const user = userEvent.setup();
    let promoted = false;
    const { requests } = mockApi({
      "GET /api/variables": () => variables(entry({ version: promoted ? 4 : 3 })),
      "GET /api/variables/versions": () => [
        version(4, promoted ? "active" : "candidate"),
        version(3, promoted ? "previous" : "active"),
        version(2, "previous"),
        version(1, "revoked"),
      ],
      "POST /api/variables/promote": () => {
        promoted = true;
      },
    });
    renderPage(opened(key));
    const selected = await openVersions(user);
    expect(await within(selected).findByText("run/example/step")).toBeInTheDocument();
    expect(within(selected).getAllByText(/alice/).length).toBeGreaterThan(0);
    expect(within(selected).getByText("Retired credential")).toBeInTheDocument();
    expect(within(selected).queryByRole("button", { name: "Revoke v1" })).not.toBeInTheDocument();

    await user.click(within(selected).getByRole("button", { name: "Make active v4" }));
    await user.click(within(selected).getByRole("button", { name: "Make v4 active" }));
    await waitFor(() => expect(requests.find((r) => r.path.endsWith("/promote"))?.body).toEqual({
      key,
      version: 4,
      expectedCurrentVersion: 3,
      verificationNote: null,
    }));
    expect(new URLSearchParams(requests.find((r) => r.path.endsWith("/versions"))?.search).get("key")).toBe(key);
    expect(await within(selected).findByText("v4 active")).toBeInTheDocument();
  });

  it("makes a previous version active again with a note", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/variables": () => variables(),
      "GET /api/variables/versions": () => [version(3, "active"), version(2, "previous")],
      "POST /api/variables/promote": () => undefined,
    });
    renderPage(opened(key));
    const selected = await openVersions(user);
    await user.click(await within(selected).findByRole("button", { name: "Make active again v2" }));
    const note = within(selected).getByLabelText("Note, optional");
    expect(note).toHaveFocus();
    await user.type(note, "Rolling back");
    await user.click(within(selected).getByRole("button", { name: "Make v2 active" }));
    await waitFor(() => expect(requests.find((r) => r.path.endsWith("/promote"))?.body).toEqual({
      key,
      version: 2,
      expectedCurrentVersion: 3,
      verificationNote: "Rolling back",
    }));
  });

  it("shows a conflict when making a version active, and reloads", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /api/variables": () => variables(),
      "GET /api/variables/versions": () => [version(4, "candidate"), version(3, "active")],
      "POST /api/variables/promote": () => problem(409, "Active version changed"),
    });
    renderPage(opened(key));
    const selected = await openVersions(user);
    await user.click(await within(selected).findByRole("button", { name: "Make active v4" }));
    await user.click(within(selected).getByRole("button", { name: "Make v4 active" }));
    const alert = await within(selected).findByRole("alert");
    expect(alert).toHaveTextContent("Active version changed");
    await user.click(within(alert).getByRole("button", { name: "Refresh" }));
    expect(within(selected).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(selected).queryByLabelText("Note, optional")).not.toBeInTheDocument();
  });

  it("shows a version's value compared with the active one, or alone", async () => {
    const user = userEvent.setup();
    const values: Record<number, string> = { 4: "A=1\nB=4\n", 3: "A=1\nB=3\n", 2: "A=1\nB=2\nC=2\n" };
    const { requests } = mockApi({
      "GET /api/variables": () => variables(),
      "GET /api/variables/versions": () => [version(4, "revoked"), version(3, "active"), version(2, "previous")],
      "POST /api/variables/versions/reveal": ({ body }) => {
        const asked = (body as { version: number }).version;
        return { key, version: asked, value: values[asked] };
      },
    });
    renderPage(opened(key));
    const selected = await openVersions(user);
    await user.click(await within(selected).findByRole("button", { name: "Show the value of v2" }));

    const diff = await within(selected).findByRole("group", { name: "Changes from v3 to v2" });
    expect(diff).toHaveTextContent("Removed: B=3");
    expect(diff).toHaveTextContent("Added: B=2");
    expect(diff).toHaveTextContent("Added: C=2");
    expect(within(selected).getByText(/From v3 to v2: B changed, C added\./)).toBeInTheDocument();
    expect(requests.filter((r) => r.path.endsWith("/versions/reveal")).map((r) => r.body)).toEqual([
      { key, version: 2 },
      { key, version: 3 },
    ]);

    await user.selectOptions(within(selected).getByLabelText("Compare with"), "v4");
    expect(await within(selected).findByRole("group", { name: "Changes from v4 to v2" })).toHaveTextContent("Removed: B=4");
    await user.selectOptions(within(selected).getByLabelText("Compare with"), "Nothing, show the value");
    expect(within(selected).getByRole("group", { name: "Value of v2" })).toHaveTextContent("C=2");

    await user.click(within(selected).getByRole("button", { name: "Hide the value of v2" }));
    expect(within(selected).queryByRole("group", { name: "Value of v2" })).not.toBeInTheDocument();
    expect(selected).not.toHaveTextContent("C=2");
  });

  it("deletes a version that is not active, after asking", async () => {
    const user = userEvent.setup();
    let deleted = false;
    const { requests } = mockApi({
      "GET /api/variables": () => variables(entry({ latestVersion: 4, newerVersion: deleted ? null : 4 })),
      "GET /api/variables/versions": () => [...(deleted ? [] : [version(4, "revoked")]), version(3, "active")],
      "DELETE /api/variables/versions": () => {
        deleted = true;
      },
    });
    renderPage(opened(key));
    const selected = await openVersions(user);
    expect(await within(selected).findByRole("button", { name: "Delete v4" })).toBeInTheDocument();
    expect(within(selected).queryByRole("button", { name: "Delete v3" })).not.toBeInTheDocument();

    await user.click(within(selected).getByRole("button", { name: "Delete v4" }));
    const dialog = await screen.findByRole("dialog", { name: `Delete v4 of ${key}?` });
    await user.click(within(dialog).getByRole("button", { name: "Delete v4" }));
    await waitFor(() => expect(requests.some((r) => r.method === "DELETE")).toBe(true));
    const sent = new URLSearchParams(requests.find((r) => r.method === "DELETE")?.search);
    expect([sent.get("key"), sent.get("version")]).toEqual([key, "4"]);
    await waitFor(() => expect(within(selected).queryByRole("button", { name: "Delete v4" })).not.toBeInTheDocument());
  });

  it("requires a reason to revoke and shows the revoked state", async () => {
    const user = userEvent.setup();
    let revoked = false;
    const { requests } = mockApi({
      "GET /api/variables": () => variables(entry({ revoked, lines: revoked ? null : 1 })),
      "GET /api/variables/versions": () => [version(4, "candidate"), version(3, revoked ? "revoked" : "active")],
      "POST /api/variables/revoke": () => {
        revoked = true;
      },
    });
    renderPage(opened(key));
    const selected = await openVersions(user);
    await user.click(await within(selected).findByRole("button", { name: "Revoke v3" }));
    expect(within(selected).getByText(/cannot retract already delivered credentials/)).toBeInTheDocument();
    const confirm = within(selected).getByRole("button", { name: "Revoke v3" });
    expect(confirm).toBeDisabled();
    await user.type(within(selected).getByLabelText("Reason for revoking"), "   ");
    expect(confirm).toBeDisabled();
    await user.type(within(selected).getByLabelText("Reason for revoking"), "Credential retired ");
    await user.click(confirm);
    await waitFor(() => expect(requests.find((r) => r.path.endsWith("/revoke"))?.body).toEqual({ key, version: 3, reason: "Credential retired" }));
    expect(await within(selected).findByText("The active version is revoked")).toBeInTheDocument();
    expect(within(selected).getByText("v3 revoked")).toBeInTheDocument();
  });
});

describe("VariablesPage new entry", () => {
  const store = () => ({
    entries: [entry(), entry({ key: "proxmox/site-a/ca", visibility: "plain", value: "cert", version: 1, latestVersion: 1 })],
    missing: [{ key: "dns/technitium/admin-password", usedBy: ["guest/krb-dns-01"], mustBePlain: false }],
    system: [],
  });

  it("starts inside the current folder, saves with the key required to be new, and opens the new key", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({ "GET /api/variables": () => store(), "PUT /api/variables": () => undefined });
    renderPage("/vault?folder=proxmox/site-a");
    await list();
    await user.click(screen.getByRole("button", { name: "Set a variable" }));
    const form = await screen.findByRole("region", { name: "New entry" });
    const field = within(form).getByLabelText<HTMLInputElement>("Key");
    expect(field).toHaveValue("proxmox/site-a/");
    expect(field).toHaveFocus();
    expect(field.selectionStart).toBe("proxmox/site-a/".length);
    await user.type(within(form).getByLabelText("Value"), "private-value");
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();

    await user.type(field, "backup/token");
    await user.click(within(form).getByRole("button", { name: "Plain" }));
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
      key: "proxmox/site-a/backup/token",
      value: "private-value",
      visibility: "plain",
      description: null,
      expectedCurrentVersion: 0,
    }));
    await waitFor(() => expect(address()).toBe("?folder=proxmox/site-a/backup&key=proxmox/site-a/backup/token"));
  });

  it("offers to open a key that is already set instead of saving it", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage("/vault?folder=proxmox/site-a");
    await list();
    await user.click(screen.getByRole("button", { name: "Set a variable" }));
    const form = await screen.findByRole("region", { name: "New entry" });
    await user.type(within(form).getByLabelText("Key"), "ca");
    await user.type(within(form).getByLabelText("Value"), "x");
    expect(within(form).getByText("This key is already set.")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    await user.click(within(form).getByRole("button", { name: "Open it" }));
    await user.click(within(screen.getByRole("dialog", { name: "Drop the changes?" })).getByRole("button", { name: "Drop them" }));
    expect(address()).toBe("?folder=proxmox/site-a&key=proxmox/site-a/ca");
  });

  it("starts from a key that is referenced but not set, from every folder", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage("/vault?folder=proxmox/site-a");
    const strip = await screen.findByRole("region", { name: "Referenced keys that are not set" });
    expect(strip).toHaveTextContent("1 key is referenced but not set");
    expect(strip).toHaveTextContent("dns/technitium/admin-password");
    expect(strip).toHaveTextContent("Used by guest/krb-dns-01");
    await user.type(screen.getByRole("searchbox", { name: "Search all keys" }), "nothing-matches");
    expect(strip).toHaveTextContent("dns/technitium/admin-password");
    await user.click(within(strip).getByRole("button", { name: "Set dns/technitium/admin-password" }));
    expect(within(await screen.findByRole("region", { name: "New entry" })).getByLabelText("Key")).toHaveValue("dns/technitium/admin-password");
  });

  it("starts from an empty key at the root and in All keys, and refuses keys the server would", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({ "GET /api/variables": () => store() });
    renderPage();
    await list();
    await user.click(screen.getByRole("button", { name: "Set a variable" }));
    let form = await screen.findByRole("region", { name: "New entry" });
    expect(within(form).getByLabelText("Key")).toHaveValue("");
    await user.click(within(form).getAllByRole("button", { name: "Cancel" })[0]);

    await user.click(screen.getByRole("button", { name: "All keys" }));
    await user.click(screen.getByRole("button", { name: "Set a variable" }));
    form = await screen.findByRole("region", { name: "New entry" });
    const field = within(form).getByLabelText("Key");
    expect(field).toHaveValue("");
    await user.type(within(form).getByLabelText("Value"), "never-sent");
    await user.type(field, "proxmox/.hidden");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    await user.clear(field);
    await user.type(field, "system/forbidden");
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(requests.every((r) => r.method === "GET")).toBe(true);
  });
});

describe("VariablesPage folders", () => {
  const siteAToken = "proxmox/site-a/api-token";
  const siteACa = "proxmox/site-a/ca";
  const siteBToken = "proxmox/site-b/api-token";

  function store(overrides: { entries?: Variable[] } = {}) {
    return {
      entries: [
        entry({ key: siteAToken }),
        entry({ key: siteACa, visibility: "plain", value: "visible-certificate", description: "Root CA", version: 1, latestVersion: 1, usedBy: [] }),
        entry({ key: siteBToken, version: 2, latestVersion: 2, revoked: true, lines: null, description: null, usedBy: ["recipe/site-b"] }),
        entry({ key: "solo", visibility: "plain", value: "1", description: null, version: 1, latestVersion: 1, usedBy: [] }),
      ],
      missing: [],
      system: [],
      ...overrides,
    };
  }

  it("opens at the root with folders first and a single-segment key as an entry", async () => {
    mockApi({ "GET /api/variables": () => store() });
    renderPage();
    const items = within(await list()).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("proxmox");
    expect(items[0]).toHaveTextContent("3 entries");
    expect(items[1]).toHaveTextContent("solo");
    expect(screen.getByRole("button", { name: "Folders" })).toHaveAttribute("aria-current", "page");
    expect(within(tree()).getByRole("link", { name: /Entries/ })).toHaveAttribute("aria-current", "page");
    expect(document.body).not.toHaveTextContent(siteAToken);
  });

  it("moves through folders by the list, the tree and the path", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage();
    await user.click(within(await list()).getByRole("link", { name: /proxmox/ }));
    await user.click(within(await list()).getByRole("link", { name: /site-a/ }));
    expect(address()).toBe("?folder=proxmox/site-a");
    const here = screen.getByRole("navigation", { name: "Folder" });
    expect(within(here).getByText("site-a")).toHaveAttribute("aria-current", "page");
    expect(within(tree()).getByRole("link", { name: /site-a/ })).toHaveAttribute("aria-current", "page");
    expect(within(await list()).getByRole("link", { name: /api-token/ })).toHaveAttribute("title", siteAToken);

    await user.click(within(tree()).getByRole("link", { name: /site-b/ }));
    expect(address()).toBe("?folder=proxmox/site-b");
    await user.click(within(screen.getByRole("navigation", { name: "Folder" })).getByRole("link", { name: "Entries" }));
    expect(address()).toBe("?folder=");
    expect(screen.queryByRole("navigation", { name: "Folder" })).not.toBeInTheDocument();
  });

  it("expands and collapses folders in the tree", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage();
    await list();
    expect(within(tree()).queryByRole("link", { name: /site-a/ })).not.toBeInTheDocument();
    await user.click(within(tree()).getByRole("button", { name: "Expand proxmox" }));
    expect(within(tree()).getByRole("link", { name: /site-a 2/ })).toBeInTheDocument();
    await user.click(within(tree()).getByRole("button", { name: "Collapse proxmox" }));
    expect(within(tree()).queryByRole("link", { name: /site-a/ })).not.toBeInTheDocument();
  });

  it("opens an entry from the list, marks it, and keeps the folder in the address", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage("/vault?folder=proxmox/site-a");
    const rows = await list();
    expect(within(within(rows).getByRole("link", { name: /api-token/ })).getByText("Concealed")).toBeInTheDocument();
    expect(within(rows).getByText("visible-certificate")).toBeInTheDocument();
    await user.click(within(rows).getByRole("link", { name: /api-token/ }));
    expect(address()).toBe(`?folder=proxmox/site-a&key=${siteAToken}`);
    expect(within(rows).getByRole("link", { name: /api-token/ })).toHaveAttribute("aria-current", "true");
    expect(within(await pane()).getByRole("heading", { name: "api-token" })).toBeInTheDocument();
  });

  it("copies the full key from the pane", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("isSecureContext", true);
    mockApi({ "GET /api/variables": () => store() });
    renderPage(opened(siteAToken));
    await user.click(within(await pane()).getByRole("button", { name: `Copy ${siteAToken}` }));
    expect(await navigator.clipboard.readText()).toBe(siteAToken);
  });

  it("shows a key that is also a folder as both", async () => {
    const consoleError = vi.spyOn(console, "error");
    mockApi({ "GET /api/variables": () => store({ entries: [entry({ key: "a/b" }), entry({ key: "a/b/c" })] }) });
    renderPage("/vault?folder=a");
    const rows = await list();
    expect(within(rows).getByRole("link", { name: /^b 1 entry/ })).toBeInTheDocument();
    expect(within(rows).getByRole("link", { name: /^b .*v3/ })).toHaveAttribute("title", "a/b");
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("rolls revoked entries and newer versions up to folder rows, and marks them on entries", async () => {
    mockApi({ "GET /api/variables": () => store() });
    renderPage("/vault?folder=proxmox");
    const rows = await list();
    const siteA = within(rows).getByRole("link", { name: /site-a/ });
    expect(within(siteA).getByText("1 with a newer version")).toBeInTheDocument();
    expect(within(siteA).queryByText(/revoked/)).not.toBeInTheDocument();
    const siteB = within(rows).getByRole("link", { name: /site-b/ });
    expect(siteB).toHaveTextContent("1 entry");
    expect(within(siteB).getByText("1 revoked")).toBeInTheDocument();
  });

  it("remembers All keys with only the view's name, and lets a folder link override it once", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    const { unmount } = renderPage();
    await user.click(await screen.findByRole("button", { name: "All keys" }));
    expect(within(await list()).getByRole("link", { name: /api-token.*proxmox\/site-a\// })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Folders" })).not.toBeInTheDocument();
    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem(viewStorageKey)).toBe("all");
    unmount();

    const again = renderPage();
    expect(await screen.findByText("4 keys")).toBeInTheDocument();
    again.unmount();

    renderPage("/vault?folder=proxmox");
    expect(within(await list()).getByRole("link", { name: /site-a/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "All keys" }));
    expect(address()).toBe("");
  });

  it("ignores a stored view it does not know", async () => {
    window.localStorage.setItem(viewStorageKey, "something-else");
    mockApi({ "GET /api/variables": () => store() });
    renderPage();
    expect(within(await list()).getByRole("link", { name: /proxmox/ })).toBeInTheDocument();
  });

  it("searches every folder by key, description, and consumer, never values or the URL", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage("/vault?folder=proxmox/site-a");
    await list();
    const box = screen.getByRole("searchbox", { name: "Search all keys" });

    await user.type(box, "SITE-B");
    expect(within(await list()).getByRole("link", { name: /api-token/ })).toHaveAttribute("title", siteBToken);
    expect(screen.queryByRole("navigation", { name: "Folder" })).not.toBeInTheDocument();
    expect(screen.getByText("1 of 4")).toBeInTheDocument();
    expect(address()).toBe("?folder=proxmox/site-a");

    await user.clear(box);
    await user.type(box, "root ca");
    expect(within(await list()).getByRole("link", { name: /ca/ })).toHaveAttribute("title", siteACa);

    await user.clear(box);
    await user.type(box, "recipe/site-b");
    expect(within(await list()).getByRole("link", { name: /api-token/ })).toHaveAttribute("title", siteBToken);

    await user.clear(box);
    await user.type(box, "visible-certificate");
    expect(screen.getByText("No key matches this search")).toBeInTheDocument();

    await user.clear(box);
    expect(screen.getByRole("navigation", { name: "Folder" })).toBeInTheDocument();
  });

  it.each(["system", "system/git"])("never opens the reserved scope from ?folder=%s", async (folder) => {
    mockApi({
      "GET /api/variables": () => ({
        ...store(),
        entries: [...store().entries, entry({ key: "system/git/credential" })],
        missing: [{ key: "system/git/other", usedBy: [], mustBePlain: false }],
        system: [{ key: "system/git/credential", visibility: "secret", updatedAt: createdAt }],
      }),
    });
    renderPage(`/vault?folder=${folder}`);
    expect(within(await list()).getByRole("link", { name: /proxmox/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^system/ })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("credential");
    expect(screen.queryByRole("region", { name: "Referenced keys that are not set" })).not.toBeInTheDocument();
  });

  it("lists a single-segment key named system like any other", async () => {
    mockApi({ "GET /api/variables": () => store({ entries: [entry({ key: "system" }), entry({ key: "System/x" })] }) });
    renderPage();
    const rows = await list();
    expect(within(rows).getByRole("link", { name: /^system .*v3/ })).toBeInTheDocument();
    expect(within(rows).getByRole("link", { name: /^System/ })).toBeInTheDocument();
  });

  it("falls back to the deepest folder that still exists", async () => {
    mockApi({ "GET /api/variables": () => store() });
    renderPage("/vault?folder=proxmox/site-a/gone/deeper");
    expect(within(await list()).getByRole("link", { name: /api-token/ })).toHaveAttribute("title", siteAToken);
    expect(within(screen.getByRole("navigation", { name: "Folder" })).getByText("site-a")).toHaveAttribute("aria-current", "page");
  });

  it("starts a key a definition names as a host key as plain, and saves it plain", async () => {
    const user = userEvent.setup();
    const hostKey = "proxmox/ziost/ssh-host-key";
    const { requests } = mockApi({
      "GET /api/variables": () => ({ ...store(), missing: [{ key: hostKey, usedBy: ["home/ziost"], mustBePlain: true }] }),
      "PUT /api/variables": () => undefined,
    });
    renderPage();
    const strip = await screen.findByRole("region", { name: "Referenced keys that are not set" });
    await user.click(within(strip).getByRole("button", { name: `Set ${hostKey}` }));
    const form = await screen.findByRole("region", { name: "New entry" });
    expect(within(form).getByRole("button", { name: "Plain" })).toHaveAttribute("aria-pressed", "true");
    expect(form).toHaveTextContent("A definition names this key as a host key, which is public.");
    await user.type(within(form).getByLabelText("Value"), "ssh-ed25519 AAAA root@ziost");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.find((r) => r.method === "PUT")?.body).toMatchObject({ key: hostKey, visibility: "plain" }));
  });

  it("starts secret again once the host key's name is replaced with another key", async () => {
    const user = userEvent.setup();
    const hostKey = "proxmox/ziost/ssh-host-key";
    mockApi({ "GET /api/variables": () => ({ ...store(), missing: [{ key: hostKey, usedBy: ["home/ziost"], mustBePlain: true }] }) });
    renderPage();
    const strip = await screen.findByRole("region", { name: "Referenced keys that are not set" });
    await user.click(within(strip).getByRole("button", { name: `Set ${hostKey}` }));
    const form = await screen.findByRole("region", { name: "New entry" });
    const field = within(form).getByLabelText("Key");
    await user.clear(field);
    await user.type(field, "proxmox/ziost/api-token");
    expect(within(form).getByRole("button", { name: "Secret" })).toHaveAttribute("aria-pressed", "true");
    expect(form).not.toHaveTextContent("host key");
  });

  it("warns when a host key is set as a secret from a key a definition names as one", async () => {
    const user = userEvent.setup();
    const hostKey = "proxmox/ziost/ssh-host-key";
    mockApi({ "GET /api/variables": () => ({ ...store(), missing: [{ key: hostKey, usedBy: ["home/ziost"], mustBePlain: true }] }) });
    renderPage();
    const strip = await screen.findByRole("region", { name: "Referenced keys that are not set" });
    await user.click(within(strip).getByRole("button", { name: `Set ${hostKey}` }));
    const form = await screen.findByRole("region", { name: "New entry" });
    await user.click(within(form).getByRole("button", { name: "Secret" }));
    expect(form).toHaveTextContent("runs refuse a host key stored as a secret");
  });

  it("deletes a key that nothing uses and closes it", async () => {
    const user = userEvent.setup();
    let entries = store().entries;
    const { requests } = mockApi({
      "GET /api/variables": () => store({ entries }),
      "DELETE /api/variables": () => {
        entries = entries.filter((e) => e.key !== siteACa);
      },
    });
    renderPage(`/vault?folder=proxmox/site-a&key=${siteACa}`);
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    await user.click(within(selected).getByRole("button", { name: `Delete ${siteACa}` }));
    const dialog = screen.getByRole("dialog", { name: `Delete ${siteACa}?` });
    expect(dialog).toHaveTextContent("What each run was given stays on record");
    expect(dialog).not.toHaveTextContent("It is still used by these");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(requests.find((r) => r.method === "DELETE")?.search).toBe(`?key=${encodeURIComponent(siteACa)}`);
    // The dialog closes before the router drops the key from the address.
    await waitFor(() => expect(address()).toBe("?folder=proxmox/site-a"));
    await waitFor(() => expect(screen.queryByTitle(siteACa)).not.toBeInTheDocument());
  });

  it("names what still uses a key, and shows the server's exact reason when deleting it is refused", async () => {
    const user = userEvent.setup();
    const reason = `'${siteBToken}' is still used by recipe/site-b, run #12. Delete it once nothing uses it.`;
    mockApi({ "GET /api/variables": () => store(), "DELETE /api/variables": () => problem(400, reason) });
    renderPage(opened(siteBToken));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    await user.click(within(selected).getByRole("button", { name: `Delete ${siteBToken}` }));
    const dialog = screen.getByRole("dialog", { name: `Delete ${siteBToken}?` });
    expect(dialog).toHaveTextContent("It is still used by these");
    expect(within(dialog).getByText("recipe/site-b")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(reason);
  });

  it("duplicates a key to a new path and opens the copy in its folder", async () => {
    const user = userEvent.setup();
    const copyKey = "proxmox/site-c/api-token";
    let entries = store().entries;
    const { requests } = mockApi({
      "GET /api/variables": () => store({ entries }),
      "POST /api/variables/duplicate": () => {
        entries = [...entries, entry({ key: copyKey, version: 1, latestVersion: 1, usedBy: [] })];
      },
    });
    renderPage(`/vault?folder=proxmox/site-a&key=${siteAToken}`);
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    await user.click(within(selected).getByRole("button", { name: "Duplicate" }));

    const dialog = screen.getByRole("dialog", { name: `Duplicate ${siteAToken}?` });
    const input = within(dialog).getByLabelText("New key");
    expect(input).toHaveValue(siteAToken);
    const confirm = within(dialog).getByRole("button", { name: "Duplicate" });
    expect(confirm).toBeDisabled();

    // Rejects an existing key and a system/ key before sending.
    await user.clear(input);
    await user.type(input, siteACa);
    expect(within(dialog).getByText("This key is already set.")).toBeInTheDocument();
    expect(confirm).toBeDisabled();

    await user.clear(input);
    await user.type(input, "system/secret");
    expect(confirm).toBeDisabled();

    await user.clear(input);
    await user.type(input, copyKey);
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(requests.find((r) => r.path.endsWith("/duplicate"))?.body).toEqual({
      sourceKey: siteAToken,
      targetKey: copyKey,
      expectedCurrentVersion: 3,
    });
    await waitFor(() => expect(address()).toBe(`?folder=proxmox/site-c&key=${copyKey}`));
  });

  it("moves an unused key to a new path and opens it there", async () => {
    const user = userEvent.setup();
    const movedKey = "proxmox/site-b/ca-cert";
    let entries = store().entries;
    const { requests } = mockApi({
      "GET /api/variables": () => store({ entries }),
      "POST /api/variables/move": () => {
        entries = entries.filter((e) => e.key !== siteACa).concat(entry({ key: movedKey, visibility: "plain", value: "PEM", version: 1, latestVersion: 1, usedBy: [] }));
      },
    });
    renderPage(`/vault?folder=proxmox/site-a&key=${siteACa}`);
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    await user.click(within(selected).getByRole("button", { name: "Move" }));

    const dialog = screen.getByRole("dialog", { name: `Move ${siteACa}?` });
    const input = within(dialog).getByLabelText("New key");
    await user.clear(input);
    await user.type(input, movedKey);
    await user.click(within(dialog).getByRole("button", { name: "Move" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(requests.find((r) => r.path.endsWith("/move"))?.body).toEqual({
      sourceKey: siteACa,
      targetKey: movedKey,
      expectedCurrentVersion: 1,
    });
    await waitFor(() => expect(address()).toBe(`?folder=proxmox/site-b&key=${movedKey}`));
  });

  it("warns when moving an in-use key and lets the operator switch to duplicating it", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage(opened(siteAToken));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    await user.click(within(selected).getByRole("button", { name: "Move" }));

    const dialog = screen.getByRole("dialog", { name: `Move ${siteAToken}?` });
    expect(dialog).toHaveTextContent("It is still used by these");
    expect(within(dialog).getByText("recipe/site-a")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "duplicate it instead" }));
    expect(screen.getByRole("dialog", { name: `Duplicate ${siteAToken}?` })).toBeInTheDocument();
  });

  it("disables Duplicate and Move when a secret has no usable active version", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store() });
    renderPage(opened(siteBToken));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Details" }));
    expect(within(selected).getByRole("button", { name: "Duplicate" })).toBeDisabled();
    expect(within(selected).getByRole("button", { name: "Move" })).toBeDisabled();
  });
});

describe("VariablesPage revealing secrets", () => {
  beforeEach(() => window.localStorage.setItem(viewStorageKey, "all"));

  const other = "proxmox/site-b/api-token";
  const env = "# app\nPORT=3000\nTOKEN=abc";
  const store = () => ({
    entries: [
      entry(),
      entry({ key: other, version: 1, latestVersion: 1, lines: 3 }),
      entry({ key: "region", visibility: "plain", value: "eu-west", version: 1, latestVersion: 1 }),
    ],
    missing: [],
    system: [],
  });
  const secrets = { [key]: "token-a-value", [other]: env };
  const reveals = (requests: { method: string; path: string; body?: unknown }[]) =>
    requests.filter((r) => r.method === "POST" && r.path.endsWith("/api/variables/reveal")).map((r) => r.body);

  it("reveals and hides one secret in the pane, asking only for its key", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({ "GET /api/variables": () => store(), "POST /api/variables/reveal": revealOf(secrets) });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Reveal" }));
    expect(await within(selected).findByText("token-a-value")).toBeInTheDocument();
    expect(within(await list()).getByText("token-a-value")).toBeInTheDocument();
    expect(reveals(requests)).toEqual([{ keys: [key] }]);
    await user.click(within(selected).getByRole("button", { name: `Hide ${key}` }));
    expect(screen.queryByText("token-a-value")).not.toBeInTheDocument();
  });

  it("shows a revealed file with line numbers and lets it be hidden", async () => {
    const user = userEvent.setup();
    mockApi({ "GET /api/variables": () => store(), "POST /api/variables/reveal": revealOf(secrets) });
    renderPage(opened(other));
    const selected = await pane();
    expect(within(selected).getByText("3 lines")).toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Reveal" }));
    const viewer = await within(selected).findByRole("group", { name: `Value of ${other}` });
    expect(viewer).toHaveTextContent("PORT=3000");
    expect(within(selected).getByRole("button", { name: "Download" })).toBeInTheDocument();
    await user.click(within(selected).getByRole("button", { name: "Hide" }));
    expect(within(selected).getByText("Concealed. 3 lines.")).toBeInTheDocument();
  });

  it("reveals every listed secret with one request, then hides them all", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({ "GET /api/variables": () => store(), "POST /api/variables/reveal": revealOf(secrets) });
    renderPage();
    const rows = await list();
    await user.click(screen.getByRole("button", { name: "Reveal all 2 secrets listed" }));
    expect(await within(rows).findByText("token-a-value")).toBeInTheDocument();
    expect(within(rows).getByText("3 lines")).toBeInTheDocument();
    expect(reveals(requests)).toEqual([{ keys: [key, other] }]);
    await user.click(screen.getByRole("button", { name: "Hide all" }));
    expect(within(rows).getAllByText("Concealed")).toHaveLength(1);
  });

  it("reveals only the secrets a search lists", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({ "GET /api/variables": () => store(), "POST /api/variables/reveal": revealOf(secrets) });
    renderPage();
    await user.type(await screen.findByRole("searchbox", { name: "Search all keys" }), "site-b");
    await user.click(screen.getByRole("button", { name: "Reveal the 1 secret listed" }));
    expect(await screen.findByRole("button", { name: "Hide all" })).toBeInTheDocument();
    expect(reveals(requests)).toEqual([{ keys: [other] }]);
  });

  it("says when a secret has no usable version, and shows the failure of a reveal", async () => {
    const user = userEvent.setup();
    let fail = false;
    mockApi({
      "GET /api/variables": () => store(),
      "POST /api/variables/reveal": (request) => (fail ? problem(500, "boom") : revealOf({})(request)),
    });
    renderPage(opened(key));
    const selected = await pane();
    await user.click(within(selected).getByRole("button", { name: "Reveal" }));
    expect(await within(selected).findByText("No usable version.")).toBeInTheDocument();

    fail = true;
    await user.click(within(await list()).getByRole("link", { name: /site-b/ }));
    await user.click(within(await pane()).getByRole("button", { name: "Reveal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The values could not be revealed.");
    expect(within(await pane()).getByText("Concealed. 3 lines.")).toBeInTheDocument();
  });
});

describe("VariablesPage options", () => {
  it("purges the secrets nothing uses, after asking, and says what was kept", async () => {
    const user = userEvent.setup();
    const unused = "old/unused-token";
    const plain = "old/unused-motd";
    let late = false;
    let finish: () => void = () => {};
    const { requests } = mockApi({
      "GET /api/variables": () => ({
        entries: [
          entry(),
          entry({ key: unused, usedBy: [] }),
          entry({ key: "old/raced", usedBy: [] }),
          entry({ key: plain, visibility: "plain", usedBy: [] }),
          ...(late ? [entry({ key: "old/set-since", usedBy: [] })] : []),
        ],
        missing: [],
        system: [],
      }),
      "POST /api/variables/purge": () =>
        new Promise((resolve) => {
          finish = () => resolve({ deleted: [unused], kept: [{ key: "old/raced", reason: "'old/raced' is still used by run #4." }] });
        }),
    });
    const { client } = renderPage();
    await user.click(await screen.findByRole("button", { name: "Options" }));
    await user.click(screen.getByRole("button", { name: /^Purge/ }));
    const dialog = await screen.findByRole("dialog", { name: "Review unused secrets" });
    expect(within(dialog).getByRole("checkbox", { name: `Purge ${unused}` })).toBeChecked();
    expect(within(dialog).queryByRole("checkbox", { name: `Purge ${key}` })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("checkbox", { name: `Purge ${plain}` })).not.toBeInTheDocument();

    // A key set while the dialog is open is not purged: only what the operator saw is sent.
    late = true;
    await client.refetchQueries();
    await screen.findByText("Deletes the 3 secrets nothing uses.");
    await user.click(within(dialog).getByRole("button", { name: "Purge 2 secrets" }));
    // While it runs nothing in the list can change, and the dialog stays, so its result is not lost.
    expect(within(dialog).getByRole("checkbox", { name: `Purge ${unused}` })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: `Exclude ${unused} from purge` })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Keep as is" }));
    expect(screen.getByRole("dialog", { name: "Review unused secrets" })).toBeInTheDocument();
    finish();

    const done = await screen.findByRole("dialog", { name: "Purge finished" });
    expect(done).toHaveTextContent("Deleted 1 secret.");
    expect(within(done).getByText(unused)).toBeInTheDocument();
    expect(done).toHaveTextContent("'old/raced' is still used by run #4.");
    const sent = requests.find((r) => r.method === "POST" && r.path === "/api/variables/purge");
    expect(sent?.body).toEqual({ keys: [unused, "old/raced"] });
  });

  it("groups the secrets by node, purges only the ticked ones, and excludes or includes one again", async () => {
    const user = userEvent.setup();
    const umbrel = "proxmox/umbrel/api-token";
    const worker = "proxmox/umbrel/worker-ct-01/enrollment_token";
    const dns = "proxmox/ziost/dns-ct-01/admin_password";
    const spare = "proxmox/ziost/ha-ct-01/recorder_password";
    const excluded = new Set([spare]);
    let release: () => void = () => {};
    const { requests } = mockApi({
      "GET /api/variables": () => ({
        entries: [umbrel, worker, dns, spare].map((k) => entry({ key: k, usedBy: [], purgeExcluded: excluded.has(k) })),
        missing: [],
        system: [],
      }),
      "POST /api/variables/purge-exclusion": ({ body }) =>
        new Promise<undefined>((resolve) => {
          release = () => {
            const { key: k, excluded: on } = body as { key: string; excluded: boolean };
            if (on) excluded.add(k);
            else excluded.delete(k);
            resolve(undefined);
          };
        }),
      "POST /api/variables/purge": () => ({ deleted: [], kept: [] }),
    });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Options" }));
    expect(screen.getByText("Deletes the 3 secrets nothing uses.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Purge/ }));
    const dialog = await screen.findByRole("dialog", { name: "Review unused secrets" });

    const ziost = within(dialog).getByRole("region", { name: "proxmox/ziost" });
    expect(within(ziost).queryByRole("checkbox", { name: `Purge ${spare}` })).not.toBeInTheDocument();
    expect(within(ziost).getByText("Excluded")).toBeInTheDocument();
    expect(ziost).toHaveTextContent("1 of 1 to purge · 1 excluded");

    // Clearing a node's checkbox leaves the other nodes ticked.
    await user.click(within(dialog).getByRole("checkbox", { name: "Purge every secret in proxmox/umbrel" }));
    expect(within(dialog).getByRole("checkbox", { name: `Purge ${umbrel}` })).not.toBeChecked();
    expect(dialog).toHaveTextContent("1 to purge · 2 kept this time · 1 excluded");

    // Excluding a secret saves it and unticks it; including one again leaves it unticked.
    await user.click(within(dialog).getByRole("button", { name: `Exclude ${dns} from purge` }));
    // One change at a time: the others wait until this one is saved.
    expect(within(dialog).getByRole("button", { name: `Include ${spare} in purge again` })).toBeDisabled();
    // Nor can the dialog close and reopen with the key ticked again before it is saved.
    await user.click(within(dialog).getByRole("button", { name: "Keep as is" }));
    expect(screen.getByRole("dialog", { name: "Review unused secrets" })).toBeInTheDocument();
    release();
    await within(dialog).findByRole("button", { name: `Include ${dns} in purge again` });
    expect(within(dialog).getByRole("button", { name: "Purge" })).toBeDisabled();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: `Include ${spare} in purge again` })).toBeEnabled());
    await user.click(within(dialog).getByRole("button", { name: `Include ${spare} in purge again` }));
    release();
    const back = await within(dialog).findByRole("checkbox", { name: `Purge ${spare}` });
    expect(back).not.toBeChecked();

    // Select all skips excluded secrets; a filter narrows what select and clear act on.
    await user.click(within(dialog).getByRole("button", { name: "Select all" }));
    expect(dialog).toHaveTextContent("3 to purge · 0 kept this time · 1 excluded");
    await user.type(within(dialog).getByRole("searchbox", { name: "Filter keys" }), "worker");
    await user.click(within(dialog).getByRole("button", { name: "Clear shown" }));
    await user.clear(within(dialog).getByRole("searchbox", { name: "Filter keys" }));
    await user.click(within(dialog).getByRole("button", { name: "Purge 2 secrets" }));

    await screen.findByRole("dialog", { name: "Purge finished" });
    const exclusions = requests.filter((r) => r.method === "POST" && r.path === "/api/variables/purge-exclusion").map((r) => r.body);
    expect(exclusions).toEqual([
      { key: dns, excluded: true },
      { key: spare, excluded: false },
    ]);
    const sent = requests.find((r) => r.method === "POST" && r.path === "/api/variables/purge");
    expect(sent?.body).toEqual({ keys: [umbrel, spare] });
  });
});

