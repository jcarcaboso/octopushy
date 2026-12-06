import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/app";
import { mockApi } from "../test/utils";

// The Backup tab is built separately; System only has to show it.
vi.mock("./settings/backup/BackupTab", () => ({ BackupTab: () => <p>Backup tab content</p> }));

afterEach(() => vi.unstubAllGlobals());

const day = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();

function schedule(enabled: boolean, consecutiveFailures = 0) {
  return { enabled, running: false, lastRun: { consecutiveFailures } };
}

function api(backup = schedule(true)) {
  const now = Date.now();
  return mockApi({
    "GET /api/auth/state": () => ({ setupRequired: false, authenticated: true, username: "ops" }),
    "GET /api/repository": () => ({ url: "https://git.example.org/lab.git", lastFetchError: null }),
    "GET /api/notifications": () => ({ items: [], nextBefore: null }),
    "GET /api/system/backup/schedule": () => backup,
    "GET /api/auth/operator-tokens": () => [
      { id: "a", name: "laptop", createdAt: at(now - day), expiresAt: at(now + 60 * day), revokedAt: null },
      { id: "b", name: "ci", createdAt: at(now - day), expiresAt: at(now + 2 * day), revokedAt: null },
      { id: "c", name: "old", createdAt: at(now - 60 * day), expiresAt: at(now - day), revokedAt: null },
      { id: "d", name: "gone", createdAt: at(now - day), expiresAt: at(now + 60 * day), revokedAt: at(now) },
    ],
  });
}

const tabs = () => within(screen.getByRole("navigation", { name: "System" }));
const loaded = () => screen.findByRole("navigation", { name: "System" });

describe("system", () => {
  it("has a tab for each part, with Tokens counting the usable ones and Backup saying its schedule", async () => {
    api();
    renderApp("/system/tokens");
    // One head for every tab: System, and the tab row names the tab.
    expect(await screen.findByRole("heading", { level: 1, name: "System" })).toBeVisible();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(tabs().getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/system",
      "/system/editor",
      "/system/agents",
      "/system/events",
      "/system/tokens",
      "/system/backup",
      "/system/appearance",
    ]);
    expect(tabs().getByRole("link", { name: "History" })).toHaveAttribute("href", "/system/events");
    // Two of the four tokens still work.
    expect(await tabs().findByRole("link", { name: "Tokens 2" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("button", { name: "New token" })).toBeVisible();
    await waitFor(() => expect(document.title).toBe("Tokens · Octopushy"));
    expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "System" })).toHaveAttribute("aria-current", "page");
  });

  it("moves between tabs", async () => {
    api();
    const user = userEvent.setup();
    renderApp("/system/tokens");
    await loaded();
    await user.click(await tabs().findByRole("link", { name: /^Backup/ }));
    expect(await screen.findByText("Backup tab content")).toBeVisible();
    expect(screen.queryByRole("button", { name: "New token" })).not.toBeInTheDocument();
    expect(tabs().getByRole("link", { name: /^Backup/ })).toHaveAttribute("aria-current", "page");
    expect(tabs().getByRole("link", { name: /^Tokens/ })).not.toHaveAttribute("aria-current");
  });

  it.each([
    ["Off", schedule(false, 3)],
    ["Failing", schedule(true, 2)],
    ["On", schedule(true, 0)],
  ])("labels Backup %s from the schedule", async (label, backup) => {
    api(backup);
    renderApp("/system/backup");
    await loaded();
    expect(await tabs().findByRole("link", { name: `Backup ${label}` })).toBeVisible();
  });
});
