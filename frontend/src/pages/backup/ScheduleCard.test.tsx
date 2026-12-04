import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { BackupSchedule } from "../../api/types";
import { schedulePoll } from "../../lib/backupSchedule";
import { mockApi, problem, renderAt } from "../../test/utils";
import { ScheduleCard } from "./ScheduleCard";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const summary = { secretEntries: 3, systemKeys: 5, agents: 2, unsettledRuns: [] };

function fixture(over: Partial<BackupSchedule> = {}): BackupSchedule {
  return {
    enabled: true,
    schedule: "0 3 * * *",
    timezone: "Europe/Madrid",
    includeSecrets: true,
    keep: 14,
    passphraseSet: true,
    changedAt: hoursAgo(24 * 9),
    changedBy: "ops",
    nextRunAt: hoursAgo(-14),
    running: false,
    lastRun: {
      attemptAt: hoursAgo(10),
      successAt: hoursAgo(10),
      successFile: "octopushy-7f3c-20261204-020000.opyb",
      failureAt: hoursAgo(72),
      failureCode: "write-failed",
      failureDetail: "No space left on device",
      consecutiveFailures: 0,
    },
    destination: { directory: "/var/lib/octopushy-backups", label: "nfs nas.home.arpa:/export/octopushy", state: "available", detail: null, freeBytes: 1_288_490_188_800 },
    files: [{ name: "octopushy-7f3c-20261204-020000.opyb", size: 4_812_000, modifiedAt: hoursAgo(10) }],
    otherFiles: 3,
    installationId: "7f3c",
    ...over,
  };
}

const poll = { ...schedulePoll };
afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(schedulePoll, poll);
});

function render() {
  return renderAt(<ScheduleCard />, { path: "/operator-access", route: "/operator-access" });
}

it("shows the destination, the last success and the files, and no old failure", async () => {
  mockApi({ "GET /api/system/backup/schedule": () => fixture() });
  render();
  expect(await screen.findByText("nfs nas.home.arpa:/export/octopushy")).toBeVisible();
  expect(screen.getByText("Available")).toBeVisible();
  expect(screen.getByText("Every day at 03:00 (Europe/Madrid)")).toBeVisible();
  expect(screen.getAllByText("octopushy-7f3c-20261204-020000.opyb")).toHaveLength(2);
  expect(screen.getByText(/3 other backup files in this folder belong to other installations/)).toBeVisible();
  // The failure three days ago came before the last success.
  expect(screen.queryByText("Last failure")).not.toBeInTheDocument();
  expect(screen.queryByText("No recent backup")).not.toBeInTheDocument();
});

it("says the share is not mounted, with the setup's link, when the directory is missing", async () => {
  mockApi({
    "GET /api/system/backup/schedule": () =>
      fixture({
        destination: { directory: "/var/lib/octopushy-backups", label: null, state: "missing", detail: "It does not exist.", freeBytes: null },
        lastRun: { ...fixture().lastRun, failureAt: hoursAgo(1), failureCode: "directory-missing", failureDetail: null, consecutiveFailures: 2 },
      }),
  });
  render();
  expect(await screen.findByText(/The NAS share is not mounted/)).toBeVisible();
  expect(screen.getByRole("link", { name: "the NAS backups setup" })).toHaveAttribute(
    "href",
    "https://github.com/jcarcaboso/octopushy/blob/main/deploy/proxmox/README.md#backups-to-a-nas",
  );
  expect(screen.getByText("Missing")).toBeVisible();
  expect(screen.getByText("Last failure")).toBeVisible();
  expect(screen.getByText(/The backup directory does not exist/)).toBeVisible();
  expect(screen.getByText("The last 2 backups have failed")).toBeVisible();
});

it("warns when the last success is older than two periods", async () => {
  mockApi({
    "GET /api/system/backup/schedule": () =>
      fixture({ lastRun: { ...fixture().lastRun, successAt: hoursAgo(24 * 4), failureAt: null, failureCode: null, failureDetail: null } }),
  });
  render();
  expect(await screen.findByText("No recent backup")).toBeVisible();
});

async function openForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Change the schedule" }));
  return screen.getByRole("form", { name: "Backup schedule" });
}

it("keeps the stored passphrase by leaving it out, and sends a weekly preset as cron", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => fixture(),
    "GET /api/system/backup": () => summary,
    "PUT /api/system/backup/schedule": ({ body }) => ({ ...fixture(), ...(body as object), changedAt: new Date().toISOString() }),
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  expect(within(form).getByText(/A passphrase is stored. Leave this empty to keep it/)).toBeVisible();
  await user.selectOptions(within(form).getByLabelText("How often"), "weekly");
  await user.selectOptions(within(form).getByLabelText("Day"), "Sunday");
  await user.clear(within(form).getByLabelText("Keep"));
  await user.type(within(form).getByLabelText("Keep"), "30");
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));

  expect(await screen.findByText("The schedule was saved.")).toBeVisible();
  const put = requests.find((r) => r.method === "PUT")!;
  expect(put.body).toEqual({
    enabled: true,
    schedule: "0 3 * * 0",
    timezone: "Europe/Madrid",
    includeSecrets: true,
    keep: 30,
    password: "my-password",
  });
  expect(put.body).not.toHaveProperty("passphrase");
});

it("needs the password, and checks a new passphrase, before asking the server", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => fixture(),
    "GET /api/system/backup": () => summary,
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));
  expect(within(form).getByText("Type your password to save the schedule.")).toHaveClass("field__error");

  await user.type(within(form).getByLabelText("New passphrase"), "short");
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));
  expect(within(form).getByText(/At least 12 characters/)).toHaveClass("field__error");
  expect(within(form).getByText("The passphrases differ.")).toBeVisible();
  expect(requests.filter((r) => r.method === "PUT")).toHaveLength(0);
});

it("sends a new passphrase, and says a wrong password or a refused schedule", async () => {
  let reply: Response = problem(403, "Forbidden");
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => fixture(),
    "GET /api/system/backup": () => summary,
    "PUT /api/system/backup/schedule": () => reply,
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  await user.type(within(form).getByLabelText("New passphrase"), "a long passphrase");
  await user.type(within(form).getByLabelText("Repeat the passphrase"), "a long passphrase");
  await user.type(within(form).getByLabelText("Your password"), "not-my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent("The password is wrong.");
  expect(requests.find((r) => r.method === "PUT")!.body).toMatchObject({ passphrase: "a long passphrase" });

  reply = problem(400, "The schedule runs more than once an hour.");
  await user.selectOptions(within(form).getByLabelText("How often"), "custom");
  await user.clear(within(form).getByLabelText("Cron"));
  await user.type(within(form).getByLabelText("Cron"), "*/5 * * * *");
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));
  await waitFor(() => expect(within(form).getByRole("alert")).toHaveTextContent("The schedule runs more than once an hour."));
  expect(requests.filter((r) => r.method === "PUT").at(-1)!.body).toMatchObject({ schedule: "*/5 * * * *" });
});

it("starts a backup now and asks again until it is written", async () => {
  schedulePoll.everyMs = 10;
  let state: "idle" | "running" | "done" = "idle";
  let runningAsks = 0;
  const written = { name: "octopushy-7f3c-20261204-110000.opyb", size: 4_830_000, modifiedAt: new Date().toISOString() };
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => {
      if (state === "running" && ++runningAsks >= 3) state = "done";
      if (state === "running") return fixture({ running: true });
      if (state === "done") return fixture({ files: [written, ...fixture().files], lastRun: { ...fixture().lastRun, successAt: written.modifiedAt, successFile: written.name } });
      return fixture();
    },
    "POST /api/system/backup/schedule/run": () => {
      state = "running";
      return new Response(null, { status: 202 });
    },
  });
  const user = userEvent.setup();
  render();
  await user.click(await screen.findByRole("button", { name: "Back up now" }));
  expect(await screen.findByText("The backup finished. Its result is below.")).toBeVisible();
  expect(screen.getAllByText(written.name).length).toBeGreaterThan(0);
  expect(requests.filter((r) => r.method === "GET" && r.path === "/api/system/backup/schedule").length).toBeGreaterThanOrEqual(4);
  expect(screen.getByRole("button", { name: "Back up now" })).toBeEnabled();
});

it("disables Back up now while a backup is being written, and says when another one is", async () => {
  mockApi({
    "GET /api/system/backup/schedule": () => fixture({ running: true }),
  });
  render();
  expect(await screen.findByText(/A backup is being written\./)).toBeVisible();
  expect(screen.getByRole("button", { name: "Back up now" })).toBeDisabled();
});

it("says a backup is already being written on 409", async () => {
  mockApi({
    "GET /api/system/backup/schedule": () => fixture(),
    "POST /api/system/backup/schedule/run": () => problem(409, "Conflict"),
  });
  const user = userEvent.setup();
  render();
  await user.click(await screen.findByRole("button", { name: "Back up now" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("A backup is being written. Try again once it is done.");
});
