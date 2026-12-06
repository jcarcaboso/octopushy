import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupSchedule } from "../../../api/types";
import { browserTimeZone, schedulePoll } from "../../../lib/backupSchedule";
import { formatBytes } from "../../../lib/format";
import { mockApi, problem, renderAt } from "../../../test/utils";
import { BackupTab } from "./BackupTab";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const directory = "/var/lib/octopushy-backups";
const summary = { secretEntries: 3, systemKeys: 5, agents: 2, unsettledRuns: [] };
const noBucket: BackupSchedule["s3"] = {
  endpoint: null, region: "us-east-1", bucket: null, prefix: "", pathStyle: true, accessKeyId: null, secretKeySet: false,
  certificateSha256: null, deleteOld: true, insecure: false,
};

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
    s3: noBucket,
    destination: { kind: "directory", location: directory, directory, endpoint: null, label: "nfs nas.home.arpa:/export/octopushy", state: "available", detail: null, freeBytes: 1_288_490_188_800 },
    files: [{ name: "octopushy-7f3c-20261204-020000.opyb", size: 4_812_000, modifiedAt: hoursAgo(10) }],
    otherFiles: 3,
    installationId: "7f3c",
    ...over,
  };
}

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

/** Never saved: the server reports UTC and the directory, with nothing mounted there. */
const fresh = () =>
  fixture({
    enabled: false,
    passphraseSet: false,
    changedAt: null,
    changedBy: null,
    nextRunAt: null,
    timezone: "UTC",
    destination: { ...fixture().destination, label: null, state: "missing", detail: "It does not exist.", freeBytes: null },
    files: [],
    otherFiles: 0,
    lastRun: { attemptAt: null, successAt: null, successFile: null, failureAt: null, failureCode: null, failureDetail: null, consecutiveFailures: 0, pruneWarning: null },
  });

const poll = { ...schedulePoll };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.assign(schedulePoll, poll);
});

function render() {
  return renderAt(<BackupTab />, { path: "/system/tokens", route: "/system/tokens?tab=backup" });
}

type User = ReturnType<typeof userEvent.setup>;

/** Types the password into the prompt and confirms it; returns the prompt. */
async function confirm(user: User, confirmLabel = "Save", password = "my-password") {
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Your password"), password);
  await user.click(within(dialog).getByRole("button", { name: confirmLabel }));
  return dialog;
}

const puts = (requests: { method: string; body: unknown }[]) => requests.filter((r) => r.method === "PUT");
const tab = (name: RegExp) => screen.getByRole("tab", { name });
const pane = () => screen.getByRole("tabpanel");

describe("the plan", () => {
  it("says the schedule, the last and next backups and where they go, and no old failure", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fixture() });
    render();
    const plan = await screen.findByRole("region", { name: "The plan" });
    expect(within(plan).getByText("Every day at 03:00 (Europe/Madrid)")).toBeVisible();
    expect(within(plan).getByText("Keeps 14")).toBeVisible();
    expect(within(plan).getByText("Passphrase set")).toBeVisible();
    expect(within(plan).getByText("Secrets included")).toBeVisible();
    expect(within(plan).getByText("the NAS directory")).toBeVisible();
    // The failure three days ago came before the last success.
    expect(screen.queryByText(/failed/)).not.toBeInTheDocument();
    expect(screen.queryByText("No recent backup.")).not.toBeInTheDocument();
    expect(screen.getByText(/Changed/)).toHaveTextContent("by ops");
  });

  it("says what to do next when off, and offers Back up now only with a passphrase stored", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fresh() });
    render();
    expect(await screen.findByText(/Scheduled backups are off\. Choose a place below, then set a passphrase/)).toBeVisible();
    expect(screen.getByText("No passphrase")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Back up now" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Changed/)).not.toBeInTheDocument();
  });

  it("says the last backups failed, with the failure and its detail", async () => {
    mockApi({
      "GET /api/system/backup/schedule": () =>
        fixture({
          destination: { ...fixture().destination, state: "missing", detail: "It does not exist.", freeBytes: null },
          lastRun: { ...fixture().lastRun, failureAt: hoursAgo(1), failureCode: "directory-missing", failureDetail: "ENOENT", consecutiveFailures: 2 },
        }),
    });
    render();
    expect(await screen.findByText("The last 2 backups have failed.")).toBeVisible();
    expect(screen.getByText(/The backup directory does not exist/)).toBeVisible();
    expect(screen.getByText("ENOENT")).toBeVisible();
    expect(screen.getByText(/Last good backup/)).toBeVisible();
  });

  it("still says a backup failed when the schedule is off, as one started with Back up now can", async () => {
    mockApi({
      "GET /api/system/backup/schedule": () =>
        fixture({
          enabled: false,
          lastRun: { ...fixture().lastRun, failureAt: hoursAgo(1), failureCode: "write-failed", failureDetail: "ENOSPC", consecutiveFailures: 1 },
        }),
    });
    render();
    expect(await screen.findByText("The last 1 backup has failed.")).toBeVisible();
    expect(screen.getByText("ENOSPC")).toBeVisible();
    expect(screen.queryByText(/Scheduled backups are off/)).not.toBeInTheDocument();
  });

  it("warns when the last success is older than two periods", async () => {
    mockApi({
      "GET /api/system/backup/schedule": () =>
        fixture({ lastRun: { ...fixture().lastRun, successAt: hoursAgo(24 * 4), failureAt: null, failureCode: null, failureDetail: null } }),
    });
    render();
    expect(await screen.findByText("No recent backup")).toBeVisible();
  });

  it("keeps the stored passphrase by leaving it out, and sends a weekly preset as cron", async () => {
    const { requests } = mockApi({
      "GET /api/system/backup/schedule": () => fixture(),
      "GET /api/system/backup": () => summary,
      "PUT /api/system/backup/schedule": ({ body }) => ({ ...fixture(), ...(body as object), changedAt: new Date().toISOString() }),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "The plan" });
    expect(within(form).getByLabelText("New passphrase")).toHaveAttribute("placeholder", "Stored. Leave empty to keep it");
    expect(within(form).getByLabelText("New passphrase")).not.toHaveAttribute("aria-invalid");
    await user.selectOptions(within(form).getByLabelText("How often"), "weekly");
    await user.selectOptions(within(form).getByLabelText("Day"), "Sunday");
    await user.clear(within(form).getByLabelText("Keep"));
    await user.type(within(form).getByLabelText("Keep"), "30");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await confirm(user);

    expect(await screen.findByText("The plan was saved.")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(puts(requests)[0].body).toEqual({
      enabled: true,
      schedule: "0 3 * * 0",
      timezone: "Europe/Madrid",
      includeSecrets: true,
      keep: 30,
      password: "my-password",
      destinationKind: "directory",
    });
  });

  it("checks the passphrase and keep before asking for the password", async () => {
    const { requests } = mockApi({
      "GET /api/system/backup/schedule": () => fixture({ passphraseSet: false, enabled: false }),
      "GET /api/system/backup": () => summary,
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "The plan" });
    await user.click(within(form).getByRole("switch", { name: "Take backups on this schedule" }));
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(within(form).getByText(/Set a passphrase to turn the schedule on/)).toHaveClass("field__error");

    await user.type(within(form).getByLabelText("Passphrase"), "short");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(within(form).getByText(/At least 12 characters/)).toHaveClass("field__error");
    expect(within(form).getByText("The passphrases differ.")).toBeVisible();

    await user.clear(within(form).getByLabelText("Keep"));
    await user.type(within(form).getByLabelText("Keep"), "400");
    expect(within(form).getByText(/From 1 to 365/)).toHaveClass("field__error");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(puts(requests)).toHaveLength(0);
  });

  it("offers this browser's zone before the schedule was ever saved", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fresh(), "GET /api/system/backup": () => summary });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Time zone")).toHaveValue(browserTimeZone());
  });

  it("sends a new passphrase, and puts a refused setting back in the form", async () => {
    const { requests } = mockApi({
      "GET /api/system/backup/schedule": () => fixture(),
      "GET /api/system/backup": () => summary,
      "PUT /api/system/backup/schedule": () => problem(400, "The schedule runs more than once an hour."),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "The plan" });
    await user.type(within(form).getByLabelText("New passphrase"), "a long passphrase");
    await user.type(within(form).getByLabelText("Repeat it"), "a long passphrase");
    await user.selectOptions(within(form).getByLabelText("How often"), "custom");
    await user.clear(within(form).getByLabelText("Cron"));
    await user.type(within(form).getByLabelText("Cron"), "*/5 * * * *");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await confirm(user);

    await waitFor(() => expect(within(form).getByRole("alert")).toHaveTextContent("The schedule runs more than once an hour."));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(puts(requests)[0].body).toMatchObject({ passphrase: "a long passphrase", schedule: "*/5 * * * *" });
    // The form keeps what was typed, to fix it.
    expect(within(form).getByLabelText("Cron")).toHaveValue("*/5 * * * *");
  });

  it("turns Keep off when old backups are left to the bucket", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => s3Fixture({}, { deleteOld: false }), "GET /api/system/backup": () => summary });
    const user = userEvent.setup();
    render();
    expect(await screen.findByText("Keeps all")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Keep")).toBeDisabled();
    expect(screen.getByText(/No effect: the bucket's lifecycle rules delete old backups/)).toBeVisible();
  });
});

describe("the password prompt", () => {
  it("stays open with the field cleared on a wrong password or too many attempts, and saves with the right one", async () => {
    let reply: () => Response | BackupSchedule = () => problem(403, "Forbidden");
    const { requests } = mockApi({
      "GET /api/system/backup/schedule": () => fixture(),
      "GET /api/system/backup": () => summary,
      "PUT /api/system/backup/schedule": () => reply(),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByText("Type your password.")).toBeVisible();
    expect(puts(requests)).toHaveLength(0);

    await confirm(user, "Save", "not-my-password");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The password is wrong.");
    expect(within(dialog).getByLabelText("Your password")).toHaveValue("");
    expect(dialog).toHaveAttribute("open");

    reply = () => problem(429, "Too Many Requests");
    await confirm(user, "Save", "again");
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent(/Too many password attempts/));

    reply = () => fixture();
    await confirm(user);
    expect(await screen.findByText("The plan was saved.")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(puts(requests).map((r) => (r.body as { password: string }).password)).toEqual(["not-my-password", "again", "my-password"]);
  });
});

describe("Back up now", () => {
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
    expect(await screen.findByText("The backup finished. Its result is above.")).toBeVisible();
    expect(screen.getByText(written.name)).toBeVisible();
    expect(requests.filter((r) => r.method === "GET" && r.path === "/api/system/backup/schedule").length).toBeGreaterThanOrEqual(4);
    expect(screen.getByRole("button", { name: "Back up now" })).toBeEnabled();
  });

  it("is disabled while a backup is being written", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fixture({ running: true }) });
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
});

describe("where backups go", () => {
  it("selects the NAS directory in use, with its mount, free space and files", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fixture() });
    render();
    await screen.findByRole("region", { name: "The plan" });
    expect(tab(/NAS directory/)).toHaveAttribute("aria-selected", "true");
    expect(tab(/NAS directory/)).toHaveTextContent("In use");
    expect(tab(/S3 bucket/)).not.toHaveTextContent("In use");
    expect(tab(/S3 bucket/)).toHaveTextContent("Not set up");
    expect(within(pane()).getByText("Available")).toBeVisible();
    expect(within(pane()).getByText("nfs nas.home.arpa:/export/octopushy")).toBeVisible();
    expect(within(pane()).getByText(formatBytes(1_288_490_188_800))).toBeVisible();
    expect(within(pane()).getByText("octopushy-7f3c-20261204-020000.opyb")).toBeVisible();
    expect(within(pane()).getByText(/3 other backup files in this directory belong to other installations/)).toBeVisible();
    expect(within(pane()).queryByRole("button", { name: "Send scheduled backups here" })).not.toBeInTheDocument();
  });

  it("says the share is not mounted, with the setup's link, when the directory is missing", async () => {
    mockApi({
      "GET /api/system/backup/schedule": () =>
        fixture({
          destination: { ...fixture().destination, label: null, state: "missing", detail: "It does not exist.", freeBytes: null },
          files: [],
          lastRun: { ...fixture().lastRun, failureAt: hoursAgo(1), failureCode: "directory-missing", failureDetail: null, consecutiveFailures: 2 },
        }),
    });
    render();
    expect(await screen.findByText(/The NAS share is not mounted/)).toBeVisible();
    expect(within(pane()).getByRole("link", { name: "How to mount a NAS share" })).toHaveAttribute(
      "href",
      "https://github.com/jcarcaboso/octopushy/blob/main/deploy/proxmox/README.md#backups-to-a-nas",
    );
    expect(within(pane()).getByText("Missing")).toBeVisible();
    expect(within(pane()).getByText("It does not exist.")).toBeVisible();
    expect(within(pane()).getByText("The directory cannot be read.")).toBeVisible();
    expect(tab(/NAS directory/)).toHaveTextContent("Missing");
  });

  it("selects the S3 bucket before the schedule was ever saved, with its form open and nothing in use", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fresh() });
    render();
    await screen.findByRole("region", { name: "The plan" });
    expect(tab(/S3 bucket/)).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("In use")).not.toBeInTheDocument();
    expect(within(pane()).getByRole("form", { name: "S3 bucket" })).toBeVisible();
    expect(within(pane()).getByRole("button", { name: "Save and send backups here" })).toBeVisible();
    expect(within(pane()).getByRole("button", { name: "Save only" })).toBeVisible();
  });

  it("shows a bucket in use by its connection, with its files", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => s3Fixture() });
    render();
    await screen.findByRole("region", { name: "The plan" });
    expect(tab(/S3 bucket/)).toHaveAttribute("aria-selected", "true");
    expect(tab(/S3 bucket/)).toHaveTextContent("In use");
    expect(tab(/S3 bucket/)).toHaveTextContent("octopushy-backups at minio.home.arpa:9000");
    expect(within(pane()).getByText("Available")).toBeVisible();
    expect(within(pane()).getByText("Secret key").nextElementSibling).toHaveTextContent("stored");
    expect(within(pane()).getByText("checked by its chain")).toBeVisible();
    expect(within(pane()).getByText(/1 other backup file under this prefix belongs to other installations/)).toBeVisible();
    expect(screen.queryByText("The S3 endpoint uses plain http")).not.toBeInTheDocument();
    expect(screen.queryByText("Some old backups were not deleted")).not.toBeInTheDocument();
    expect(tab(/NAS directory/)).toHaveTextContent("Not in use");
  });

  it("warns about a plain http endpoint and old backups the last run could not delete", async () => {
    const pruneWarning = "2 old backups could not be deleted (AccessDenied), as without permission to delete.";
    mockApi({
      "GET /api/system/backup/schedule": () =>
        s3Fixture({ lastRun: { ...fixture().lastRun, pruneWarning } }, { endpoint: "http://nas.home.arpa:9000", insecure: true }),
    });
    render();
    expect(await screen.findByText("The S3 endpoint uses plain http")).toBeVisible();
    expect(screen.getByText(/The backups are still encrypted and the secret key is never sent/)).toBeVisible();
    expect(screen.getByText("Some old backups were not deleted")).toBeVisible();
    expect(screen.getByText(pruneWarning)).toBeVisible();
    expect(screen.queryByText(/failed/)).not.toBeInTheDocument();
  });

  it("says a bucket refused the credentials, in its row, its pane and the plan", async () => {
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
    expect(await screen.findByText("The bucket could not be listed")).toBeVisible();
    expect(screen.getByText(/The bucket refused the credentials\. Check the access key/)).toBeVisible();
    expect(screen.getAllByText(failureDetail)).toHaveLength(2);
    expect(tab(/S3 bucket/)).toHaveTextContent(`Not answering: ${failureDetail}`);
    expect(within(pane()).getByText("Not answering")).toBeVisible();
    expect(within(pane()).getByText("The bucket cannot be listed.")).toBeVisible();
  });
});

describe("the bucket", () => {
  async function fillBucket(user: User, form: HTMLElement) {
    await user.type(within(form).getByLabelText("Endpoint URL"), "https://minio.home.arpa:9000");
    await user.type(within(form).getByLabelText("Bucket"), "octopushy-backups");
    await user.type(within(form).getByLabelText(/Prefix/), "octopushy/");
    await user.type(within(form).getByLabelText("Access key ID"), "octopushy-backups");
    await user.type(within(form).getByLabelText("Secret access key"), "the-secret");
  }

  const bucketBody = {
    endpoint: "https://minio.home.arpa:9000",
    region: "us-east-1",
    bucket: "octopushy-backups",
    prefix: "octopushy/",
    pathStyle: true,
    accessKeyId: "octopushy-backups",
    secretKey: "the-secret",
    certificateSha256: null,
    deleteOld: true,
  };

  it("Save only stores the bucket and keeps backups where they go, in this browser's zone", async () => {
    const { requests } = mockApi({
      "GET /api/system/backup/schedule": () => fresh(),
      "PUT /api/system/backup/schedule": () => ({ ...fresh(), s3: s3Settings, changedAt: new Date().toISOString(), changedBy: "ops" }),
    });
    const user = userEvent.setup();
    render();
    const form = await screen.findByRole("form", { name: "S3 bucket" });
    await fillBucket(user, form);
    await user.click(within(form).getByRole("button", { name: "Save only" }));
    await confirm(user);

    expect(await screen.findByText("The bucket was saved.")).toBeVisible();
    expect(screen.queryByText(/Use Back up now to check/)).not.toBeInTheDocument();
    expect(puts(requests)[0].body).toEqual({
      enabled: false,
      schedule: "0 3 * * *",
      timezone: browserTimeZone(),
      includeSecrets: true,
      keep: 14,
      password: "my-password",
      destinationKind: "directory",
      s3: bucketBody,
    });
    // Saved, the bucket shows as its connection, with the way to send backups there.
    expect(tab(/S3 bucket/)).toHaveAttribute("aria-selected", "true");
    expect(within(pane()).getByRole("button", { name: "Send scheduled backups here" })).toBeVisible();
    expect(tab(/NAS directory/)).toHaveTextContent("In use");
  });

  it("Save and send backups here switches to the bucket, with a pin, and asks to check it may write", async () => {
    const { requests } = mockApi({
      "GET /api/system/backup/schedule": () => fresh(),
      "PUT /api/system/backup/schedule": () => s3Fixture({ enabled: false }),
    });
    const user = userEvent.setup();
    render();
    const form = await screen.findByRole("form", { name: "S3 bucket" });
    await fillBucket(user, form);
    await user.click(within(form).getByText("Self-signed certificate"));
    await user.type(within(form).getByLabelText(/Certificate SHA-256/), "AB:".repeat(31) + "AB");
    await user.click(within(form).getByRole("button", { name: "Save and send backups here" }));
    await confirm(user);

    expect(await screen.findByText(/Use Back up now to check/)).toBeVisible();
    expect(puts(requests)[0].body).toMatchObject({
      destinationKind: "s3",
      s3: { ...bucketBody, certificateSha256: "AB:".repeat(31) + "AB" },
    });
    expect(tab(/S3 bucket/)).toHaveTextContent("In use");
  });

  it("checks the settings before asking for the password", async () => {
    const { requests } = mockApi({ "GET /api/system/backup/schedule": () => fresh() });
    const user = userEvent.setup();
    render();
    const form = await screen.findByRole("form", { name: "S3 bucket" });
    expect(within(form).getByRole("switch", { name: "Bucket in the path" })).toBeChecked();
    expect(within(form).getByRole("switch", { name: "Delete old backups" })).toBeChecked();
    await user.type(within(form).getByLabelText("Endpoint URL"), "ftp://nas");
    await user.click(within(form).getByRole("button", { name: "Save only" }));
    expect(within(form).getByText(/The endpoint must be an http or https URL/)).toHaveClass("field__error");
    expect(within(form).getByText("Give the bucket's name.")).toHaveClass("field__error");
    expect(within(form).getByText("Give the access key ID.")).toHaveClass("field__error");
    expect(within(form).getByText("Give the secret key: none is stored yet.")).toHaveClass("field__error");

    await user.clear(within(form).getByLabelText("Endpoint URL"));
    await user.type(within(form).getByLabelText("Endpoint URL"), "http://nas.home.arpa:9000");
    expect(within(form).getByText("Plain http is not encrypted on the network")).toBeVisible();
    await user.click(within(form).getByText("Self-signed certificate"));
    await user.type(within(form).getByLabelText(/Certificate SHA-256/), "ab".repeat(32));
    expect(within(form).getByText("A certificate pin needs an https endpoint.")).toHaveClass("field__error");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(puts(requests)).toHaveLength(0);
  });

  it("keeps the stored secret key and sends the rest unchanged when the connection is edited", async () => {
    const { requests } = mockApi({
      "GET /api/system/backup/schedule": () => s3Fixture(),
      "PUT /api/system/backup/schedule": () => s3Fixture({}, { bucket: "other-bucket" }),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Edit connection" }));
    const form = screen.getByRole("form", { name: "S3 bucket" });
    expect(within(form).getByLabelText("Endpoint URL")).toHaveValue("https://minio.home.arpa:9000");
    expect(within(form).getByLabelText("Secret access key")).toHaveAttribute("placeholder", "Stored. Leave empty to keep it");
    expect(within(form).getByLabelText("Secret access key")).not.toHaveAttribute("aria-invalid");
    expect(within(form).queryByRole("button", { name: "Save only" })).not.toBeInTheDocument();
    await user.clear(within(form).getByLabelText("Bucket"));
    await user.type(within(form).getByLabelText("Bucket"), "other-bucket");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await confirm(user);

    expect(await screen.findByText("The bucket was saved.")).toBeVisible();
    expect(screen.getByText(/Use Back up now to check/)).toBeVisible();
    const body = puts(requests)[0].body as Record<string, unknown> & { s3: Record<string, unknown> };
    expect(body).toMatchObject({ enabled: true, schedule: "0 3 * * *", timezone: "Europe/Madrid", keep: 14, includeSecrets: true, destinationKind: "s3" });
    expect(body).not.toHaveProperty("passphrase");
    expect(body.s3).toMatchObject({ bucket: "other-bucket", endpoint: "https://minio.home.arpa:9000", accessKeyId: "octopushy-backups" });
    expect(body.s3.secretKey).toBeNull();
  });

  it("shows the server's words when it refuses the settings, in the bucket's form", async () => {
    mockApi({
      "GET /api/system/backup/schedule": () => s3Fixture(),
      "PUT /api/system/backup/schedule": () =>
        problem(400, "That is not a bucket name: use 3 to 63 lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit."),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole("button", { name: "Edit connection" }));
    const form = screen.getByRole("form", { name: "S3 bucket" });
    await user.clear(within(form).getByLabelText("Bucket"));
    await user.type(within(form).getByLabelText("Bucket"), "Not_A_Bucket");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await confirm(user);
    expect(await within(form).findByRole("alert")).toHaveTextContent("That is not a bucket name");
    expect(within(form).getByLabelText("Bucket")).toHaveValue("Not_A_Bucket");
  });
});

it("Send scheduled backups here changes only where backups go", async () => {
  const { requests } = mockApi({
    "GET /api/system/backup/schedule": () => s3Fixture({ keep: 21, includeSecrets: false, schedule: "30 2 * * sun" }),
    "PUT /api/system/backup/schedule": () => fixture(),
  });
  const user = userEvent.setup();
  render();
  await screen.findByRole("region", { name: "The plan" });
  await user.click(tab(/NAS directory/));
  expect(within(pane()).getByText(/Its state is checked once backups are sent here/)).toBeVisible();
  await user.click(within(pane()).getByRole("button", { name: "Send scheduled backups here" }));
  await confirm(user, "Send backups here");

  expect(await screen.findByText("Scheduled backups now go here.")).toBeVisible();
  expect(puts(requests)[0].body).toEqual({
    enabled: true,
    schedule: "30 2 * * sun",
    timezone: "Europe/Madrid",
    includeSecrets: false,
    keep: 21,
    password: "my-password",
    destinationKind: "directory",
  });
  expect(tab(/NAS directory/)).toHaveTextContent("In use");
});

describe("this computer", () => {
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

  async function open(user: User) {
    await screen.findByRole("region", { name: "The plan" });
    await user.click(tab(/This computer/));
    return screen.getByRole("form", { name: "Download a backup" });
  }

  async function fill(user: User, form: HTMLElement, passphrase: string, repeat: string) {
    await user.type(within(form).getByLabelText("Passphrase"), passphrase);
    await user.type(within(form).getByLabelText("Repeat it"), repeat);
  }

  it("includes secrets by default and says what leaving them out means", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fixture(), "GET /api/system/backup": () => summary });
    const user = userEvent.setup();
    render();
    const form = await open(user);
    const toggle = within(form).getByRole("switch", { name: "Include secrets" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(await within(form).findByText(/3 secret entries and 5 system\/ keys/)).toBeVisible();
    expect(within(form).getByText(/2 agents must enroll again/)).toBeVisible();
  });

  it("refuses a short or mismatched passphrase without asking for the password", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fixture(), "GET /api/system/backup": () => summary });
    const user = userEvent.setup();
    render();
    const form = await open(user);
    await fill(user, form, "short", "short");
    await user.click(within(form).getByRole("button", { name: "Download backup" }));
    expect(within(form).getByText(/At least 12 characters/)).toHaveClass("field__error");
    await user.type(within(form).getByLabelText("Passphrase"), "-but-long-now");
    expect(within(form).getByText("The passphrases differ.")).toBeVisible();
    await user.click(within(form).getByRole("button", { name: "Download backup" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("warns that runs not settled are not in the backup, with links to them", async () => {
    mockApi({ "GET /api/system/backup/schedule": () => fixture(), "GET /api/system/backup": () => ({ ...summary, unsettledRuns: [running] }) });
    const user = userEvent.setup();
    render();
    await open(user);
    expect(await screen.findByText("1 run is not settled")).toBeVisible();
    expect(screen.getByRole("link", { name: "Run #7" })).toHaveAttribute("href", "/runs/run-7");
    expect(screen.getByText("home/pve01/bb")).toBeVisible();
  });

  it("downloads the file under the server's name after the password, and clears the fields", async () => {
    const { requests } = mockApi({
      "GET /api/system/backup/schedule": () => fixture(),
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
    const form = await open(user);
    await user.click(within(form).getByRole("switch", { name: "Include secrets" }));
    await fill(user, form, "a long passphrase", "a long passphrase");
    await user.click(within(form).getByRole("button", { name: "Download backup" }));
    await confirm(user, "Download");

    expect(await screen.findByText("The backup was downloaded")).toBeVisible();
    expect(requests.find((r) => r.method === "POST")!.body).toEqual({
      password: "my-password",
      passphrase: "a long passphrase",
      includeSecrets: false,
    });
    expect(created).toHaveBeenCalledOnce();
    expect(clicked).toEqual(["octopushy-20261203-101500.opyb"]);
    await waitFor(() => expect(revoked).toHaveBeenCalledWith("blob:backup"), { timeout: 2_000 });
    expect(within(form).getByLabelText("Passphrase")).toHaveValue("");
    expect(within(form).getByLabelText("Repeat it")).toHaveValue("");
  });

  it("keeps the prompt open on a wrong password, and says another backup is being written in the pane", async () => {
    let reply = () => problem(403, "Forbidden");
    mockApi({
      "GET /api/system/backup/schedule": () => fixture(),
      "GET /api/system/backup": () => summary,
      "POST /api/system/backup": () => reply(),
    });
    const user = userEvent.setup();
    render();
    const form = await open(user);
    await fill(user, form, "a long passphrase", "a long passphrase");
    await user.click(within(form).getByRole("button", { name: "Download backup" }));
    const dialog = await confirm(user, "Download", "not-my-password");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The password is wrong.");
    expect(created).not.toHaveBeenCalled();

    reply = () => problem(409, "Conflict");
    await confirm(user, "Download");
    expect(await within(form).findByRole("alert")).toHaveTextContent("Another backup is being written");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
