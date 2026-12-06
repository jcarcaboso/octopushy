import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { mockApi, renderAt, type RecordedRequest } from "../test/utils";
import { restartPoll } from "../lib/backup";
import { SetupPage } from "./SetupPage";

const setupState = { setupRequired: true, authenticated: false, username: null };
const restoredSummary = {
  createdAt: "2026-12-01T08:30:00Z",
  appVersion: "0.12.1",
  createdBy: "ops",
  includesSecrets: false,
  omittedKeys: ["system/agent-ca/key", "apps/outline/env"],
  counts: { users: 1 },
  unsettledRuns: [{ id: "run-7", number: 7, status: "running", operation: "provision", resource: "home/pve01/bb" }],
};

function backupProblem(status: number, kind: string) {
  return new Response(JSON.stringify({ status, title: "Server words", type: `urn:octopushy:backup:${kind}` }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

/** The setup page, and a sign-in page to land on. */
function renderSetup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/setup"]}>
        <Routes>
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/login" element={<h1>Sign in</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function restore(user: ReturnType<typeof userEvent.setup>, passphrase = "the passphrase") {
  await user.click(await screen.findByRole("button", { name: "Restore from backup" }));
  expect(screen.getByRole("heading", { name: "Restore from a backup" })).toBeVisible();
  expect(screen.getByText("setup-code")).toBeInTheDocument();
  await user.upload(screen.getByLabelText("Backup file"), new File(["sealed"], "octopushy-20261201-083000.opyb"));
  await user.type(screen.getByLabelText("Passphrase"), passphrase);
  await user.type(screen.getByLabelText("Setup code"), " CODE ");
  await user.click(screen.getByRole("button", { name: "Restore the backup" }));
}

/** The multipart fields sent, in order. (jsdom's File does not cross into Node's FormData, so the file's part is empty here.) */
async function fields(request: RecordedRequest) {
  expect(request.type).toMatch(/^multipart\/form-data; boundary=/);
  const text = await (request.body as Blob).text();
  return [...text.matchAll(/name="(\w+)"(?:; filename="[^"]*")?\r\n(?:Content-Type: [^\r]*\r\n)?\r\n([^\r]*)\r\n/g)].map((m) => [m[1], m[2]]);
}

describe("SetupPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("explains where the code is, checks the password, and creates the account", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/auth/state": () => ({ setupRequired: true, authenticated: false, username: null }),
      "POST /api/auth/setup": () => ({ setupRequired: false, authenticated: true, username: "ops" }),
    });

    renderAt(<SetupPage />, { path: "/setup", route: "/setup" });
    expect(await screen.findByRole("heading", { name: "Create the account" })).toBeInTheDocument();
    expect(screen.getByText("setup-code")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Setup code"), " abcd2345wxyz ");
    await user.type(screen.getByLabelText("Username"), "ops");
    await user.type(screen.getByLabelText("Password"), "short");
    expect(screen.getByText(/At least 12 characters/)).toHaveClass("field__error");

    await user.type(screen.getByLabelText("Password"), "-but-long-now");
    await user.type(screen.getByLabelText("Repeat the password"), "short-but-long-now");
    await user.click(screen.getByRole("button", { name: "Create the account" }));

    await waitFor(() => expect(requests.some((r) => r.method === "POST")).toBe(true));
    expect(requests.find((r) => r.method === "POST")!.body).toEqual({
      setupCode: "abcd2345wxyz",
      username: "ops",
      password: "short-but-long-now",
    });
  });

  it("does not send mismatched passwords", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/auth/state": () => ({ setupRequired: true, authenticated: false, username: null }),
    });

    renderAt(<SetupPage />, { path: "/setup", route: "/setup" });
    await user.type(await screen.findByLabelText("Setup code"), "CODE");
    await user.type(screen.getByLabelText("Username"), "ops");
    await user.type(screen.getByLabelText("Password"), "a-long-password-1");
    await user.type(screen.getByLabelText("Repeat the password"), "a-long-password-2");
    expect(screen.getByText("The passwords differ.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create the account" }));
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
    // The error is words with an icon, and submitting takes you to the field that stops it.
    expect(screen.getByText("The passwords differ.").querySelector("svg")).not.toBeNull();
    expect(screen.getByLabelText("Repeat the password")).toHaveFocus();
  });

  it("takes you to a short password when you submit, marked invalid with its error", async () => {
    const user = userEvent.setup();
    const { requests } = mockApi({
      "GET /api/auth/state": () => ({ setupRequired: true, authenticated: false, username: null }),
    });

    renderAt(<SetupPage />, { path: "/setup", route: "/setup" });
    await user.type(await screen.findByLabelText("Setup code"), "CODE");
    await user.type(screen.getByLabelText("Username"), "ops");
    await user.type(screen.getByLabelText("Password"), "short");
    await user.click(screen.getByRole("button", { name: "Create the account" }));

    const password = screen.getByLabelText("Password");
    expect(password).toHaveFocus();
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAccessibleDescription(/At least 12 characters/);
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
  });

  describe("restore", () => {
    const poll = { ...restartPoll };
    afterEach(() => Object.assign(restartPoll, poll));

    it("sends the file, shows what was restored and goes to sign in once the server is back", async () => {
      Object.assign(restartPoll, { everyMs: 10, giveUpMs: 60_000 });
      let restarted = false;
      let back = false;
      let asks = 0;
      const { requests } = mockApi({
        "GET /api/auth/state": () => {
          if (!restarted) return setupState;
          // The old process answers once, then it is gone until the new one answers.
          asks++;
          if (asks > 1 && !back) return new Response(null, { status: 502 });
          return { setupRequired: false, authenticated: false, username: null };
        },
        "POST /api/setup/restore": () => {
          restarted = true;
          return restoredSummary;
        },
      });
      const user = userEvent.setup();
      renderSetup();
      await restore(user);

      expect(await screen.findByText("The backup was restored")).toBeVisible();
      const post = requests.find((r) => r.method === "POST")!;
      expect(post.headers.get("X-Octopushy-Setup-Code")).toBe("CODE");
      // The passphrase first, then the file, and nothing else: the setup code is not a field.
      expect(await fields(post)).toEqual([
        ["passphrase", "the passphrase"],
        ["file", ""],
      ]);

      expect(screen.getByText("Left out")).toBeVisible();
      expect(screen.getByText("0.12.1")).toBeVisible();
      expect(screen.getByText("system/agent-ca/key")).toBeVisible();
      expect(screen.getByText(/Run #7/)).toBeVisible();
      expect(screen.getByText(/Agents come back paused/)).toBeVisible();
      expect(screen.getByText(/proposes a provision run/)).toBeVisible();
      await waitFor(() => expect(asks).toBeGreaterThanOrEqual(3));
      expect(screen.getByText("The backup was restored")).toBeVisible();
      back = true;

      expect(await screen.findByRole("heading", { name: "Sign in" })).toBeVisible();
    });

    it("sends the user to sign in when setup is already done", async () => {
      let done = false;
      mockApi({
        "GET /api/auth/state": () => (done ? { setupRequired: false, authenticated: false, username: null } : setupState),
        "POST /api/setup/restore": () => {
          done = true;
          return new Response(null, { status: 404 });
        },
      });
      const user = userEvent.setup();
      renderSetup();
      await restore(user);
      expect(await screen.findByRole("heading", { name: "Sign in" })).toBeVisible();
    });

    it("tells why the backup was refused, by its type", async () => {
      const cases: [string, Response | (() => Response), RegExp][] = [
        ["wrong-passphrase", () => backupProblem(400, "wrong-passphrase"), /The passphrase does not open this backup/],
        ["not-empty", () => backupProblem(409, "not-empty"), /already has an account or data of its own/],
        ["not-a-backup", () => backupProblem(400, "not-a-backup"), /not an Octopushy backup/],
        ["setup code", () => new Response(JSON.stringify({ status: 403, title: "Forbidden" }), { status: 403 }), /The setup code is wrong/],
        ["malformed", () => new Response(JSON.stringify({ status: 400, title: "Send the passphrase field first." }), { status: 400 }), /upload was not accepted/],
        ["rate limited", () => new Response(null, { status: 429 }), /Wait 15 minutes/],
      ];
      for (const [, reply, message] of cases) {
        mockApi({
          "GET /api/auth/state": () => setupState,
          "POST /api/setup/restore": reply as () => Response,
        });
        const user = userEvent.setup();
        const { unmount } = renderSetup();
        await restore(user);
        expect(await screen.findByRole("alert")).toHaveTextContent(message);
        expect(screen.queryByText("The backup was restored")).not.toBeInTheDocument();
        unmount();
      }
    });
  });
});
