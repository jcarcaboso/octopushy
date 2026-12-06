import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { mockApi, problem } from "../test/utils";
import { LoginPage } from "./LoginPage";

const signedOut = { setupRequired: false, authenticated: false, username: null };
const signedIn = { setupRequired: false, authenticated: true, username: "ops" };

/** The sign-in page, and the pages it can send you to. */
function renderLogin(route = "/login") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/setup" element={<h1>Setup</h1>} />
          <Route path="/" element={<h1>Home</h1>} />
          <Route path="/runs" element={<h1>Runs</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("LoginPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is Deck's sign-in: the name as heading, the logo beside it, fields a password manager finds", async () => {
    mockApi({ "GET /api/auth/state": () => signedOut });
    const { container } = renderLogin();

    expect(await screen.findByRole("heading", { level: 1, name: "octopushy" })).toBeVisible();
    expect(screen.getByRole("form", { name: "Sign in" })).toBeInTheDocument();
    // The logo is decoration here: the name beside it already says it.
    expect(container.querySelector(".signin__art .logo")).toHaveAttribute("aria-hidden", "true");

    const user = screen.getByLabelText("Username");
    expect(user).toHaveFocus();
    expect(user).toHaveAttribute("autocomplete", "username");
    expect(user).toBeRequired();
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "current-password");
    expect(password).toBeRequired();
  });

  it("signs in, says so while it waits, and goes where next points", async () => {
    let answer: (value: Response) => void = () => {};
    const { requests } = mockApi({
      "GET /api/auth/state": () => signedOut,
      "POST /api/auth/login": () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const user = userEvent.setup();
    renderLogin("/login?next=%2Fruns");

    await user.type(await screen.findByLabelText("Username"), "ops");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("button", { name: "Signing in…" })).toBeDisabled();
    expect(requests.find((r) => r.method === "POST")!.body).toEqual({ username: "ops", password: "correct horse" });
    answer(new Response(JSON.stringify(signedIn), { status: 200, headers: { "content-type": "application/json" } }));
    expect(await screen.findByRole("heading", { name: "Runs" })).toBeVisible();
  });

  it("goes home, not off the site, when next points elsewhere", async () => {
    mockApi({ "GET /api/auth/state": () => signedOut, "POST /api/auth/login": () => signedIn });
    const user = userEvent.setup();
    renderLogin("/login?next=%2F%2Fevil.example");

    await user.type(await screen.findByLabelText("Username"), "ops");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Home" })).toBeVisible();
  });

  it("announces a refusal with an icon and words, and lets you try again", async () => {
    mockApi({
      "GET /api/auth/state": () => signedOut,
      "POST /api/auth/login": () => problem(401, "The user name or password is wrong."),
    });
    const user = userEvent.setup();
    renderLogin();

    await user.type(await screen.findByLabelText("Username"), "ops");
    await user.type(screen.getByLabelText("Password"), "wrong");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The user name or password is wrong.");
    expect(alert.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("sends a fresh install to setup and a signed-in user on", async () => {
    mockApi({ "GET /api/auth/state": () => ({ ...signedOut, setupRequired: true }) });
    const { unmount } = renderLogin();
    expect(await screen.findByRole("heading", { name: "Setup" })).toBeVisible();
    unmount();

    mockApi({ "GET /api/auth/state": () => signedIn });
    renderLogin("/login?next=%2Fruns");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Runs" })).toBeVisible());
  });
});
