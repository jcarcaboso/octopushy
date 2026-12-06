import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderAt } from "../../test/utils";
import { lifeLeft, tokenState } from "./tokens";
import { TokensTab } from "./TokensTab";

afterEach(() => vi.unstubAllGlobals());

const day = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();

function render() {
  return renderAt(<TokensTab />, { path: "/system/tokens", route: "/system/tokens" });
}

async function openForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "New token" }));
  await user.type(screen.getByLabelText("Name"), "assistant");
}

it("requires explicit authorization and shows the token only until dismissed", async () => {
  const create = vi.fn(() => ({ id: "token-1", token: "synthetic-secret", expiresAt: "2026-12-01T00:00:00Z" }));
  const { requests } = mockApi({
    "GET /api/auth/operator-tokens": () => [],
    "POST /api/auth/operator-tokens": create,
  });
  const user = userEvent.setup();
  const { client } = render();
  expect(await screen.findByText("No tokens yet.")).toBeVisible();
  await openForm(user);
  expect(screen.getByText(/approves no plan, trusts no installation and updates no machine/)).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Expires after"), "90");
  expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: /I authorize CLI access/ }));
  await user.click(screen.getByRole("button", { name: "Create" }));
  expect(create).toHaveBeenCalledOnce();
  expect(requests.find((r) => r.method === "POST")?.body).toEqual({ name: "assistant", expiresInDays: 90 });

  expect(await screen.findByLabelText("Token")).toHaveValue("synthetic-secret");
  expect(screen.getByRole("region", { name: "New token" })).toHaveTextContent("assistant was created");
  expect(screen.getByRole("button", { name: "Copy token" })).toBeVisible();
  expect(screen.getByRole("button", { name: "New token" })).toBeDisabled();
  // The secret never reaches a cache or browser storage.
  const cached = JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data));
  expect(cached).not.toContain("synthetic-secret");
  expect(JSON.stringify(client.getMutationCache().getAll().map((m) => m.state.data))).not.toContain("synthetic-secret");
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);

  await user.click(screen.getByRole("button", { name: "I saved it" }));
  expect(screen.queryByLabelText("Token")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "New token" })).toBeEnabled();
});

it("closes the form on Cancel without creating anything", async () => {
  const create = vi.fn();
  mockApi({ "GET /api/auth/operator-tokens": () => [], "POST /api/auth/operator-tokens": create });
  const user = userEvent.setup();
  render();
  await openForm(user);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
  expect(create).not.toHaveBeenCalled();
});

async function createToken() {
  mockApi({
    "GET /api/auth/operator-tokens": () => [],
    "POST /api/auth/operator-tokens": () => ({ id: "token-1", token: "synthetic-secret", expiresAt: "2026-12-01T00:00:00Z" }),
  });
  const user = userEvent.setup();
  render();
  await openForm(user);
  await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Create" }));
  await screen.findByLabelText("Token");
}

it("warns on plain HTTP that the token is readable, and leaves the CA out of the login command", async () => {
  vi.stubGlobal("location", new URL("http://10.15.30.5:8081/settings"));
  await createToken();
  expect(screen.getByText("This address uses plain HTTP")).toBeVisible();
  expect(screen.getByText(/Anyone on the network path can read it/)).toBeVisible();
  expect(screen.getByText("octopushy operator login --server http://10.15.30.5:8081 --token-stdin")).toBeVisible();
});

it("keeps the CA option and shows no cleartext warning on HTTPS", async () => {
  vi.stubGlobal("location", new URL("https://octopushy.example/settings"));
  await createToken();
  expect(screen.queryByText("This address uses plain HTTP")).not.toBeInTheDocument();
  expect(
    screen.getByText("octopushy operator login --server https://octopushy.example --token-stdin --ca-file /path/to/public-ca.pem"),
  ).toBeVisible();
});

it("lists each token with its state and revokes one after a confirmation that says running work goes on", async () => {
  const now = Date.now();
  const revoke = vi.fn(() => undefined);
  mockApi({
    "GET /api/auth/operator-tokens": () => [
      { id: "a", name: "laptop", createdAt: at(now - 20 * day), expiresAt: at(now + 70 * day), revokedAt: null },
      { id: "b", name: "ci-runner", createdAt: at(now - 26 * day), expiresAt: at(now + 4 * day), revokedAt: null },
      { id: "c", name: "old-desktop", createdAt: at(now - 60 * day), expiresAt: at(now - 30 * day), revokedAt: null },
      { id: "d", name: "spare", createdAt: at(now - 40 * day), expiresAt: at(now + 50 * day), revokedAt: at(now - 3 * day) },
    ],
    "DELETE /api/auth/operator-tokens/a": revoke,
  });
  const user = userEvent.setup();
  render();
  const rows = within(await screen.findByRole("list", { name: "Tokens" })).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^laptopexpires \S.*ActiveRevoke$/),
    expect.stringMatching(/^ci-runnerexpires in 4 daysExpires soonRevoke$/),
    expect.stringMatching(/^old-desktopexpired .*ExpiredRevoke$/),
    expect.stringMatching(/^sparerevoked 3 days agoRevoked$/),
  ]);
  expect(screen.queryByRole("button", { name: "Revoke spare" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Revoke laptop" }));
  const dialog = await screen.findByRole("dialog", { name: "Revoke laptop?" });
  // It cannot be undone: the safe choice has the focus.
  expect(within(dialog).getByRole("button", { name: "Keep as is" })).toHaveFocus();
  expect(dialog).toHaveTextContent("this cannot be undone");
  expect(dialog).toHaveTextContent("This does not cancel work already approved or running.");
  await user.click(within(dialog).getByRole("button", { name: "Revoke token" }));
  await waitFor(() => expect(revoke).toHaveBeenCalledOnce());
});

describe("token state", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const token = (expires: number, revoked: string | null = null) => ({
    createdAt: at(now - 10 * day),
    expiresAt: at(now + expires),
    revokedAt: revoked,
  });

  it("is active with seven days or more left, and expires soon under that", () => {
    expect(tokenState(token(7 * day), now)).toBe("active");
    expect(tokenState(token(7 * day - 1), now)).toBe("expiring");
    expect(tokenState(token(1), now)).toBe("expiring");
  });

  it("is expired once its expiry has passed, and revoked whatever its expiry", () => {
    expect(tokenState(token(0), now)).toBe("expired");
    expect(tokenState(token(-day), now)).toBe("expired");
    expect(tokenState(token(30 * day, at(now - day)), now)).toBe("revoked");
    expect(tokenState(token(-day, at(now - 2 * day)), now)).toBe("revoked");
  });

  it("measures the life left from creation to expiry", () => {
    expect(lifeLeft(token(10 * day), now)).toBeCloseTo(0.5);
    expect(lifeLeft(token(-day), now)).toBe(0);
    expect(lifeLeft(token(10 * day, at(now)), now)).toBe(0);
  });
});
