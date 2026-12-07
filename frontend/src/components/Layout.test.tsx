import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PREFS_KEY } from "../lib/viewPrefs";
import { mockApi, renderAt } from "../test/utils";
import { Layout } from "./Layout";

function api(repository: { url: string | null; lastFetchError: string | null } = { url: "https://git.example.org/lab.git", lastFetchError: null }) {
  return mockApi({
    "GET /api/auth/state": () => ({ setupRequired: false, authenticated: true, username: "ops" }),
    "GET /api/repository": () => repository,
    "GET /api/notifications": () => ({ items: [], nextBefore: null }),
    "POST /api/auth/logout": () => undefined,
  });
}

describe("shell", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("lists the six places, then System at the foot, and keeps signing out behind the user's name", async () => {
    const user = userEvent.setup();
    const { requests } = api();
    renderAt(<Layout />, { path: "/*", route: "/" });

    const nav = screen.getByRole("navigation", { name: "Main" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Home", "Services", "Machines", "Nodes", "Runs", "Vault", "System"]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/", "/services", "/machines", "/nodes", "/runs", "/vault", "/system"]);
    expect(within(nav).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");

    const account = await screen.findByRole("button", { name: "ops" });
    expect(screen.getByText("Sign out")).not.toBeVisible();
    await user.click(account);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(requests.map((request) => `${request.method} ${request.path}`)).toContain("POST /api/auth/logout"));
  });

  it("lights the place a deeper page belongs to", async () => {
    api();
    renderAt(<Layout />, { path: "/*", route: "/system/events/webhook" });
    const nav = within(screen.getByRole("navigation", { name: "Main" }));
    expect(nav.getByRole("link", { name: "System" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("link", { name: "Home" })).not.toHaveAttribute("aria-current");
  });

  it("switches Simple and Advanced from the bar and with Shift A, remembers it, and leaves text fields alone", async () => {
    const user = userEvent.setup();
    api();
    renderAt(<Layout />, { path: "/*", route: "/" });
    const simple = screen.getByRole("button", { name: "Simple" });
    const advanced = screen.getByRole("button", { name: "Advanced" });
    expect(simple).toHaveAttribute("aria-pressed", "true");

    await user.click(advanced);
    expect(advanced).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset.view).toBe("advanced");
    expect(JSON.parse(localStorage.getItem(PREFS_KEY)!).view).toBe("advanced");

    fireEvent.keyDown(document.body, { key: "A", shiftKey: true });
    expect(simple).toHaveAttribute("aria-pressed", "true");

    const field = document.createElement("input");
    document.body.appendChild(field);
    fireEvent.keyDown(field, { key: "A", shiftKey: true });
    expect(simple).toHaveAttribute("aria-pressed", "true");
    field.remove();
  });

  it("opens the sidebar as a menu and closes it on the way somewhere", async () => {
    const user = userEvent.setup();
    api();
    const { container } = renderAt(<Layout />, { path: "/*", route: "/" });
    const menu = screen.getByRole("button", { name: "Menu" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    await user.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".shell")).toHaveAttribute("data-menu", "open");
    await user.click(screen.getByRole("link", { name: "Runs" }));
    expect(menu).toHaveAttribute("aria-expanded", "false");
  });

  it("moves the focus into the opened menu, and Escape closes it and gives the focus back to the menu button", async () => {
    const user = userEvent.setup();
    api();
    renderAt(<Layout />, { path: "/*", route: "/" });
    const menu = screen.getByRole("button", { name: "Menu" });
    menu.focus();
    await user.keyboard("{Enter}");
    expect(menu).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("complementary", { name: "Sidebar" })).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard("{Escape}");
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(menu).toHaveFocus();
  });
});
