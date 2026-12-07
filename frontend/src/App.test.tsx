import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "./test/app";
import { mockApi } from "./test/utils";

// Each page is tested on its own; here only which one a path mounts, and where an old path goes.
vi.mock("./pages/HomePage", () => ({ HomePage: () => <h1>Home page</h1> }));
vi.mock("./pages/GuestPage", async () => {
  const { useState } = await import("react");
  const { Link, useParams } = await import("react-router");
  // Holds state, as a real page holds a revealed secret or a failed request's message.
  function GuestPage() {
    const { id } = useParams();
    const [held, setHeld] = useState(false);
    return (
      <>
        <h1>Guest page</h1>
        <button type="button" onClick={() => setHeld(true)}>{held ? `Holding for ${id}` : "Hold"}</button>
        <Link to="/machines/g2">Other machine</Link>
      </>
    );
  }
  return { GuestPage };
});
vi.mock("./pages/MachinesPage", () => ({ MachinesPage: () => <h1>Machines page</h1> }));
vi.mock("./pages/ChangeEditorPage", () => ({ ChangeEditorPage: () => <h1>Change editor page</h1> }));
vi.mock("./pages/NodePage", () => ({ NodePage: () => <h1>Node page</h1> }));
vi.mock("./pages/NodesPage", async (original) => ({ ...(await original<object>()), NodesPage: () => <h1>Nodes page</h1> }));
vi.mock("./pages/VaultPage", () => ({ VaultPage: () => <h1>Vault page</h1> }));
vi.mock("./pages/RepositoryPage", () => ({ RepositoryPage: () => <h1>Repository page</h1> }));
vi.mock("./pages/EditorPage", () => ({ EditorPage: () => <h1>Editor page</h1> }));
vi.mock("./pages/DraftPage", () => ({ DraftPage: () => <h1>Draft page</h1> }));
vi.mock("./pages/AgentsPage", () => ({ AgentsPage: () => <h1>Agents page</h1> }));
vi.mock("./pages/NotificationsPage", () => ({ NotificationsPage: () => <h1>Notifications page</h1> }));
vi.mock("./pages/WebhookPage", () => ({ WebhookPage: () => <h1>Webhook page</h1> }));
vi.mock("./pages/settings/TokensTab", () => ({ TokensTab: () => <p>Tokens tab</p> }));
vi.mock("./pages/settings/backup/BackupTab", () => ({ BackupTab: () => <p>Backup tab</p> }));
vi.mock("./pages/ServicesPage", () => ({ ServicesPage: () => <h1>Services page</h1> }));
vi.mock("./pages/RunsPage", () => ({ RunsPage: () => <h1>Runs page</h1> }));

afterEach(() => vi.unstubAllGlobals());

function api() {
  mockApi({
    "GET /api/auth/state": () => ({ setupRequired: false, authenticated: true, username: "ops" }),
    "GET /api/repository": () => ({ url: "https://git.example.org/lab.git", lastFetchError: null }),
    "GET /api/notifications": () => ({ items: [], nextBefore: null }),
    "GET /api/system/backup/schedule": () => ({ enabled: false, running: false, lastRun: { consecutiveFailures: 0 } }),
    "GET /api/auth/operator-tokens": () => [],
  });
}

describe("routes", () => {
  it.each([
    ["/", "Home page", "Home"],
    ["/machines", "Machines page", "Machines"],
    ["/machines/g1", "Guest page", "Machines"],
    ["/machines/g1/change", "Change editor page", "Machines"],
    ["/nodes", "Nodes page", "Nodes"],
    ["/nodes/i1", "Node page", "Nodes"],
    ["/services", "Services page", "Services"],
    ["/runs", "Runs page", "Runs"],
    ["/vault", "Vault page", "Vault"],
    ["/system", "Repository page", "System"],
    ["/system/editor", "Editor page", "System"],
    ["/system/editor/d1", "Draft page", "System"],
    ["/system/agents", "Agents page", "System"],
    ["/system/events", "Notifications page", "System"],
    ["/system/events/webhook", "Webhook page", "System"],
    ["/system/tokens", "System", "System"],
    ["/system/backup", "System", "System"],
  ])("mounts %s in the shell", async (route, heading, place) => {
    api();
    renderApp(route);
    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeVisible();
    expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: place })).toHaveAttribute("aria-current", "page");
  });

  it.each([
    ["/inventory?status=failed", "/machines?status=failed"],
    ["/guests/g1", "/machines/g1"],
    ["/guests/g1/change?host=pve02", "/machines/g1/change?host=pve02"],
    ["/installations/i1#trust", "/nodes/i1#trust"],
    ["/variables?folder=proxmox/site-a&key=k", "/vault?folder=proxmox/site-a&key=k"],
    ["/repository?tab=workflows", "/system?tab=workflows"],
    ["/editor", "/system/editor"],
    ["/editor/d1", "/system/editor/d1"],
    ["/agents", "/system/agents"],
    ["/notifications?kind=runs", "/system/events?kind=runs"],
    ["/notifications/webhook", "/system/events/webhook"],
    ["/settings", "/system/tokens"],
    ["/settings?tab=backup", "/system/backup"],
    ["/operator-access", "/system/tokens"],
    ["/deploy", "/nodes?new=machine"],
    ["/deploy?attach=120&installation=home%2Fpve01&host=pve01&name=App", "/nodes?attach=120&installation=home%2Fpve01&host=pve01&name=App&new=machine"],
  ])("sends the old %s to %s", async (from, to) => {
    api();
    const { location } = renderApp(from);
    await waitFor(() => expect(location()).toBe(to));
  });
});

it("starts a thing's page afresh when the address moves to another thing in place", async () => {
  const user = userEvent.setup();
  api();
  const { location } = renderApp("/machines/g1");
  await user.click(await screen.findByRole("button", { name: "Hold" }));
  expect(screen.getByRole("button", { name: "Holding for g1" })).toBeInTheDocument();
  await user.click(screen.getByRole("link", { name: "Other machine" }));
  expect(location()).toBe("/machines/g2");
  expect(await screen.findByRole("button", { name: "Hold" })).toBeInTheDocument();
});
