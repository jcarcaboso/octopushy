import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import { mockApi, renderAt } from "../test/utils";
import { SettingsPage } from "./SettingsPage";

// The Backup tab is built separately; the shell only has to choose it.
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
    "GET /api/system/backup/schedule": () => backup,
    "GET /api/auth/operator-tokens": () => [
      { id: "a", name: "laptop", createdAt: at(now - day), expiresAt: at(now + 60 * day), revokedAt: null },
      { id: "b", name: "ci", createdAt: at(now - day), expiresAt: at(now + 2 * day), revokedAt: null },
      { id: "c", name: "old", createdAt: at(now - 60 * day), expiresAt: at(now - day), revokedAt: null },
      { id: "d", name: "gone", createdAt: at(now - day), expiresAt: at(now + 60 * day), revokedAt: at(now) },
    ],
  });
}

describe("settings", () => {
  it("shows Tokens by default and Backup when the search asks for it, with the title following", async () => {
    api();
    const user = userEvent.setup();
    renderAt(<SettingsPage />, { path: "/settings", route: "/settings" });
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    // Two of the four tokens still work.
    const tokens = await screen.findByRole("link", { name: "Tokens 2" });
    expect(tokens).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("button", { name: "New token" })).toBeVisible();
    expect(screen.queryByText("Backup tab content")).not.toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe("Tokens · Settings · Octopushy"));

    await user.click(screen.getByRole("link", { name: /^Backup/ }));
    expect(await screen.findByText("Backup tab content")).toBeVisible();
    expect(screen.queryByRole("button", { name: "New token" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Backup/ })).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(document.title).toBe("Backup · Settings · Octopushy"));
  });

  it("opens Backup straight from ?tab=backup", async () => {
    api();
    renderAt(<SettingsPage />, { path: "/settings", route: "/settings?tab=backup" });
    expect(await screen.findByText("Backup tab content")).toBeVisible();
  });

  it.each([
    ["Off", schedule(false, 3)],
    ["Failing", schedule(true, 2)],
    ["On", schedule(true, 0)],
  ])("labels Backup %s from the schedule", async (label, backup) => {
    api(backup);
    renderAt(<SettingsPage />, { path: "/settings", route: "/settings" });
    expect(await screen.findByRole("link", { name: `Backup ${label}` })).toBeVisible();
  });

  it("sends the old CLI access address to Settings", async () => {
    api();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/operator-access"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveClass("nav__link--active");
  });
});
