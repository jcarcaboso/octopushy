import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { BackupSchedule } from "../../api/types";
import { schedulePoll } from "../../lib/backupSchedule";
import { mockApi, problem, renderAt } from "../../test/utils";
import { ScheduleCard } from "./ScheduleCard";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const directory = "/var/lib/octopushy-backups";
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
      pruneWarning: null,
    },
    destinationKind: "directory",
    s3: { endpoint: null, region: "us-east-1", bucket: null, prefix: "", pathStyle: true, accessKeyId: null, secretKeySet: false, certificateSha256: null, deleteOld: true, insecure: false },
    destination: { kind: "directory", location: directory, directory, endpoint: null, label: "nfs nas.home.arpa:/export/octopushy", state: "available", detail: null, freeBytes: 1_288_490_188_800 },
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
        destination: { ...fixture().destination, label: null, state: "missing", detail: "It does not exist.", freeBytes: null },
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
    destinationKind: "directory",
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

const s3Settings: BackupSchedule["s3"] = {
  endpoint: "https://minio.home.arpa:9000",
  region: "us-east-1",
  bucket: "octopushy-backups",
  prefix: "octopushy/",
  pathStyle: true,
  accessKeyId: "octopushy-backups",
  secretKeySet: true,
  certificateSha256: null,
  deleteOld: true,
  insecure: false,
};

/** A schedule writing to a bucket that answers. */
function s3Fixture(over: Partial<BackupSchedule> = {}, s3: Partial<BackupSchedule["s3"]> = {}): BackupSchedule {
  const settings = { ...s3Settings, ...s3 };
  return fixture({
    destinationKind: "s3",
    s3: settings,
    destination: {
      kind: "s3",
      location: `s3://${settings.bucket}/${settings.prefix}`,
      directory: null,
      endpoint: settings.endpoint,
      label: null,
      state: "available",
      detail: null,
      freeBytes: null,
    },
    otherFiles: 1,
    ...over,
  });
}

it("shows a bucket as its location and endpoint host, with no free space", async () => {
  mockApi({ "GET /api/system/backup/schedule": () => s3Fixture() });
  render();
  expect(await screen.findByText("s3://octopushy-backups/octopushy/")).toBeVisible();
  expect(screen.getByText("minio.home.arpa:9000")).toBeVisible();
  expect(screen.getByText("Available")).toBeVisible();
  expect(screen.getByText("Free space").nextElementSibling).toHaveTextContent("—");
  expect(screen.getByText("Secret key").nextElementSibling).toHaveTextContent("Set");
  expect(screen.getByText(/1 other backup file under this prefix belongs to other installations/)).toBeVisible();
  expect(screen.queryByText("The S3 endpoint uses plain http")).not.toBeInTheDocument();
  expect(screen.queryByText("Some old backups were not deleted")).not.toBeInTheDocument();
});

it("warns about a plain http endpoint, and says old backups are left to the bucket when not deleted", async () => {
  mockApi({
    "GET /api/system/backup/schedule": () => s3Fixture({}, { endpoint: "http://nas.home.arpa:9000", insecure: true, deleteOld: false }),
  });
  render();
  expect(await screen.findByText("The S3 endpoint uses plain http")).toBeVisible();
  expect(screen.getByText(/The backups are still encrypted and the secret key is never sent/)).toBeVisible();
  expect(screen.getByText("All. The bucket's lifecycle rules delete old backups.")).toBeVisible();
});

it("shows old backups the last run could not delete as a warning, not a failure", async () => {
  const pruneWarning = "2 old backups could not be deleted (AccessDenied), as without permission to delete.";
  mockApi({ "GET /api/system/backup/schedule": () => s3Fixture({ lastRun: { ...fixture().lastRun, pruneWarning } }) });
  render();
  expect(await screen.findByText("Some old backups were not deleted")).toBeVisible();
  expect(screen.getByText(pruneWarning)).toBeVisible();
  expect(screen.queryByText("Last failure")).not.toBeInTheDocument();
  expect(screen.queryByText(/backups? ha(s|ve) failed/)).not.toBeInTheDocument();
});

it("says a bucket refused the credentials", async () => {
  const failureDetail = "minio.home.arpa:9000 does not know the access key (InvalidAccessKeyId).";
  mockApi({
    "GET /api/system/backup/schedule": () =>
      s3Fixture({
        destination: { ...s3Fixture().destination, state: "error", detail: failureDetail },
        files: [],
        lastRun: { ...fixture().lastRun, failureAt: hoursAgo(1), failureCode: "auth-failed", failureDetail, consecutiveFailures: 1 },
      }),
  });
  render();
  expect(await screen.findByText(/The bucket could not be listed\. The credentials were refused/)).toBeVisible();
  expect(screen.getByText(/The bucket refused the credentials\. Check the access key/)).toBeVisible();
  expect(screen.getAllByText(failureDetail)).toHaveLength(2);
  expect(screen.getByText("The bucket cannot be listed.")).toBeVisible();
});

it("switches to a bucket with every S3 setting and the secret key, and asks to check it may write", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => fixture(),
    "GET /api/system/backup": () => summary,
    "PUT /api/system/backup/schedule": () => s3Fixture(),
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  expect(within(form).getByText(directory)).toBeVisible();
  expect(within(form).queryByLabelText("Endpoint URL")).not.toBeInTheDocument();
  await user.click(within(form).getByRole("radio", { name: "S3-compatible storage" }));
  expect(within(form).getByRole("switch", { name: "Bucket in the path (path style)" })).toBeChecked();
  expect(within(form).getByRole("switch", { name: "Delete old backups" })).toBeChecked();
  await user.type(within(form).getByLabelText("Endpoint URL"), "https://minio.home.arpa:9000");
  await user.type(within(form).getByLabelText("Bucket"), "octopushy-backups");
  await user.type(within(form).getByLabelText(/Prefix/), "octopushy/");
  await user.type(within(form).getByLabelText("Access key ID"), "octopushy-backups");
  await user.type(within(form).getByLabelText("Secret access key"), "the-secret");
  await user.type(within(form).getByLabelText(/Certificate SHA-256/), "AB:".repeat(31) + "AB");
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));

  expect(await screen.findByText(/Use Back up now to check/)).toBeVisible();
  const put = requests.find((r) => r.method === "PUT")!;
  expect(put.body).toMatchObject({
    destinationKind: "s3",
    s3: {
      endpoint: "https://minio.home.arpa:9000",
      region: "us-east-1",
      bucket: "octopushy-backups",
      prefix: "octopushy/",
      pathStyle: true,
      accessKeyId: "octopushy-backups",
      secretKey: "the-secret",
      certificateSha256: "AB:".repeat(31) + "AB",
      deleteOld: true,
    },
  });
});

it("checks the S3 settings before asking the server", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => fixture(),
    "GET /api/system/backup": () => summary,
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  await user.click(within(form).getByRole("radio", { name: "S3-compatible storage" }));
  await user.type(within(form).getByLabelText("Endpoint URL"), "ftp://nas");
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));
  expect(within(form).getByText(/The endpoint must be an http or https URL/)).toHaveClass("field__error");
  expect(within(form).getByText("Give the bucket's name.")).toHaveClass("field__error");
  expect(within(form).getByText("Give the access key ID.")).toHaveClass("field__error");
  expect(within(form).getByText("Give the secret key: none is stored yet.")).toHaveClass("field__error");

  await user.clear(within(form).getByLabelText("Endpoint URL"));
  await user.type(within(form).getByLabelText("Endpoint URL"), "http://nas.home.arpa:9000");
  expect(within(form).getByText("Plain http is not encrypted on the network")).toBeVisible();
  await user.type(within(form).getByLabelText(/Certificate SHA-256/), "ab".repeat(32));
  expect(within(form).getByText("A certificate pin needs an https endpoint.")).toHaveClass("field__error");
  expect(requests.filter((r) => r.method === "PUT")).toHaveLength(0);
});

it("leaves the S3 settings out when they were not touched", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => s3Fixture(),
    "GET /api/system/backup": () => summary,
    "PUT /api/system/backup/schedule": () => s3Fixture({ keep: 30 }),
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  expect(within(form).getByRole("radio", { name: "S3-compatible storage" })).toBeChecked();
  expect(within(form).getByLabelText("Endpoint URL")).toHaveValue("https://minio.home.arpa:9000");
  expect(within(form).getByText("A secret key is stored. Leave this empty to keep it.")).toBeVisible();
  await user.clear(within(form).getByLabelText("Keep"));
  await user.type(within(form).getByLabelText("Keep"), "30");
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));

  expect(await screen.findByText("The schedule was saved.")).toBeVisible();
  expect(screen.queryByText(/Use Back up now to check/)).not.toBeInTheDocument();
  const put = requests.find((r) => r.method === "PUT")!;
  expect(put.body).toMatchObject({ destinationKind: "s3", keep: 30 });
  expect(put.body).not.toHaveProperty("s3");
});

it("keeps the stored secret key when another S3 setting changes", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => s3Fixture(),
    "GET /api/system/backup": () => summary,
    "PUT /api/system/backup/schedule": () => s3Fixture({}, { bucket: "other-bucket" }),
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  await user.clear(within(form).getByLabelText("Bucket"));
  await user.type(within(form).getByLabelText("Bucket"), "other-bucket");
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));

  expect(await screen.findByText("The schedule was saved.")).toBeVisible();
  const body = requests.find((r) => r.method === "PUT")!.body as { s3: Record<string, unknown> };
  expect(body.s3).toMatchObject({ bucket: "other-bucket", endpoint: "https://minio.home.arpa:9000", accessKeyId: "octopushy-backups" });
  expect(body.s3.secretKey).toBeNull();
});

it("turns Keep off when old backups are left to the bucket, and switches back to the directory without the S3 settings", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => s3Fixture(),
    "GET /api/system/backup": () => summary,
    "PUT /api/system/backup/schedule": () => fixture(),
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  await user.click(within(form).getByRole("switch", { name: "Delete old backups" }));
  expect(within(form).getByLabelText("Keep")).toBeDisabled();
  expect(within(form).getByText(/Old backups are not deleted, so this has no effect/)).toBeVisible();

  await user.click(within(form).getByRole("radio", { name: "NAS directory" }));
  expect(within(form).getByLabelText("Keep")).toBeEnabled();
  expect(within(form).getByRole("link", { name: "the NAS backups setup" })).toBeVisible();
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));

  expect(await screen.findByText("The schedule was saved.")).toBeVisible();
  const put = requests.find((r) => r.method === "PUT")!;
  expect(put.body).toMatchObject({ destinationKind: "directory" });
  expect(put.body).not.toHaveProperty("s3");
});

it("shows the server's words when it refuses the S3 settings", async () => {
  mockApi({
    "GET /api/system/backup/schedule": () => s3Fixture(),
    "GET /api/system/backup": () => summary,
    "PUT /api/system/backup/schedule": () =>
      problem(400, "That is not a bucket name: use 3 to 63 lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit."),
  });
  const user = userEvent.setup();
  render();
  const form = await openForm(user);
  await user.clear(within(form).getByLabelText("Bucket"));
  await user.type(within(form).getByLabelText("Bucket"), "Not_A_Bucket");
  await user.type(within(form).getByLabelText("Your password"), "my-password");
  await user.click(within(form).getByRole("button", { name: "Save the schedule" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent("That is not a bucket name");
});
