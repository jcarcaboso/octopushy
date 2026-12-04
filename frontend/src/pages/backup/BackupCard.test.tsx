import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mockApi, problem, renderAt } from "../../test/utils";
import { BackupCard } from "./BackupCard";

const summary = { secretEntries: 3, systemKeys: 5, agents: 2, unsettledRuns: [] };
const running = { id: "run-7", number: 7, status: "running", operation: "provision", resource: "home/pve01/bb" };

let created: ReturnType<typeof vi.fn>;
let revoked: ReturnType<typeof vi.fn>;
let clicked: string[];

beforeEach(() => {
  created = vi.fn(() => "blob:backup");
  revoked = vi.fn();
  clicked = [];
  Object.defineProperty(URL, "createObjectURL", { value: created, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: revoked, configurable: true });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.download);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render() {
  return renderAt(<BackupCard />, { path: "/operator-access", route: "/operator-access" });
}

async function fill(user: ReturnType<typeof userEvent.setup>, passphrase: string, repeat: string, password = "my-password") {
  await user.type(screen.getByLabelText("Passphrase"), passphrase);
  await user.type(screen.getByLabelText("Repeat the passphrase"), repeat);
  await user.type(screen.getByLabelText("Your password"), password);
}

it("includes secrets by default and says what leaving them out means", async () => {
  mockApi({ "GET /api/system/backup": () => summary });
  const user = userEvent.setup();
  render();
  const toggle = screen.getByRole("switch", { name: "Include secrets" });
  expect(toggle).toBeChecked();
  await user.click(toggle);
  expect(await screen.findByText(/3 secret entries and 5 system\/ keys/)).toBeVisible();
  expect(screen.getByText(/2 agents must enroll again/)).toBeVisible();
  expect(screen.getByText(/Plain variables and OpenTofu state are still in the file/)).toBeVisible();
});

it("refuses a short or mismatched passphrase without asking the server", async () => {
  const { requests } = mockApi({ "GET /api/system/backup": () => summary });
  const user = userEvent.setup();
  render();
  await fill(user, "short", "short");
  await user.click(screen.getByRole("button", { name: "Download backup" }));
  expect(screen.getByText(/At least 12 characters/)).toHaveClass("field__error");

  await user.type(screen.getByLabelText("Passphrase"), "-but-long-now");
  expect(screen.getByText("The passphrases differ.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Download backup" }));
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
});

it("warns that runs not settled are not in the backup, with links to them", async () => {
  mockApi({ "GET /api/system/backup": () => ({ ...summary, unsettledRuns: [running] }) });
  render();
  expect(await screen.findByText("1 run is not settled")).toBeVisible();
  expect(screen.getByRole("link", { name: "Run #7" })).toHaveAttribute("href", "/runs/run-7");
  expect(screen.getByText("home/pve01/bb")).toBeVisible();
});

it("downloads the file under the server's name and clears the fields", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup": () => summary,
    "POST /api/system/backup": () =>
      new Response(new Blob(["encrypted"]), {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": "attachment; filename=octopushy-20261203-101500.opyb; filename*=UTF-8''octopushy-20261203-101500.opyb",
        },
      }),
  });
  const user = userEvent.setup();
  render();
  await user.click(screen.getByRole("switch", { name: "Include secrets" }));
  await fill(user, "a long passphrase", "a long passphrase");
  await user.click(screen.getByRole("button", { name: "Download backup" }));

  expect(await screen.findByText("The backup was downloaded")).toBeVisible();
  expect(requests.find((r) => r.method === "POST")!.body).toEqual({
    password: "my-password",
    passphrase: "a long passphrase",
    includeSecrets: false,
  });
  expect(created).toHaveBeenCalledOnce();
  expect(clicked).toEqual(["octopushy-20261203-101500.opyb"]);
  await waitFor(() => expect(revoked).toHaveBeenCalledWith("blob:backup"), { timeout: 2_000 });
  expect(screen.getByLabelText("Passphrase")).toHaveValue("");
  expect(screen.getByLabelText("Repeat the passphrase")).toHaveValue("");
  expect(screen.getByLabelText("Your password")).toHaveValue("");
});

it("says the password is wrong on 403", async () => {
  mockApi({
    "GET /api/system/backup": () => summary,
    "POST /api/system/backup": () => problem(403, "Forbidden"),
  });
  const user = userEvent.setup();
  render();
  await fill(user, "a long passphrase", "a long passphrase", "not-my-password");
  await user.click(screen.getByRole("button", { name: "Download backup" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The password is wrong.");
  expect(created).not.toHaveBeenCalled();
});
