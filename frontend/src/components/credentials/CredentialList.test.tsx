import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Variable } from "../../api/types";
import { credentialsOf } from "../../lib/credentials";
import { mockApi, renderAt } from "../../test/utils";
import { CredentialList } from "./CredentialList";
import { KeyControl } from "./KeyControl";

const app = "home/pve01/web/app";
const variable = (key: string, extra: Partial<Variable> = {}): Variable => ({
  key, visibility: "secret", description: null, version: 2, updatedAt: "2026-11-01T00:00:00Z", value: null, usedBy: [app], latestVersion: 2,
  revoked: false, lines: 1, newerVersion: null, purgeExcluded: false, mustBePlain: false, ...extra,
});
const credentials = credentialsOf({ entries: [variable("apps/app/web_password")], missing: [], system: [] }, app);

function setup(ui: React.ReactElement) {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  vi.stubGlobal("isSecureContext", true);
  const api = mockApi({
    "POST /api/variables/reveal": ({ body }) => ({ values: (body as { keys: string[] }).keys.map((key) => ({ key, value: "hunter2-secret" })) }),
  });
  renderAt(ui, { path: "/", route: "/" });
  return { writeText, ...api };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CredentialList", () => {
  it("copies a secret without leaving it on screen", async () => {
    const user = userEvent.setup();
    const { writeText } = setup(<CredentialList owner={app} credentials={credentials} label="Credentials of app" />);
    await user.click(screen.getByRole("button", { name: "Copy Web password" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("hunter2-secret"));
    expect(await screen.findByRole("button", { name: "Copied Web password" })).toBeInTheDocument();
    expect(screen.queryByText("hunter2-secret")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show Web password" })).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps a shown secret shown after Copy, and Hide hides it", async () => {
    const user = userEvent.setup();
    const { writeText } = setup(<CredentialList owner={app} credentials={credentials} label="Credentials of app" />);
    await user.click(screen.getByRole("button", { name: "Show Web password" }));
    expect(await screen.findByText("hunter2-secret")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy Web password" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("hunter2-secret"));
    expect(screen.getByText("hunter2-secret")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Hide Web password" }));
    expect(screen.queryByText("hunter2-secret")).not.toBeInTheDocument();
  });

  it("reveals again on a second Copy, since nothing was kept", async () => {
    const user = userEvent.setup();
    const { requests } = setup(<CredentialList owner={app} credentials={credentials} label="Credentials of app" />);
    await user.click(screen.getByRole("button", { name: "Copy Web password" }));
    await screen.findByRole("button", { name: "Copied Web password" });
    await user.click(screen.getByRole("button", { name: "Copied Web password" }));
    await waitFor(() => expect(requests.filter((r) => r.path === "/api/variables/reveal")).toHaveLength(2));
    expect(screen.queryByText("hunter2-secret")).not.toBeInTheDocument();
  });
});

describe("KeyControl", () => {
  it("keeps nothing revealed after a copy", async () => {
    const user = userEvent.setup();
    const { writeText, requests } = setup(<KeyControl credentials={credentials} name="app" />);
    await user.click(screen.getByRole("button", { name: "Copy the web password of app" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("hunter2-secret"));
    await user.click(await screen.findByRole("button", { name: "Copied the web password of app" }));
    // Nothing was kept from the first copy, so the second reveals again.
    await waitFor(() => expect(requests.filter((r) => r.path === "/api/variables/reveal")).toHaveLength(2));
  });
});
