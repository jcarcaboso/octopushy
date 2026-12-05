import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import type { BackupSchedule } from "../api/types";
import { backupFailure } from "./backup";
import {
  browserTimeZone,
  describeSchedule,
  placeInUse,
  s3Form,
  s3Update,
  scheduleBody,
  endpointHost,
  endpointProblem,
  failureIsLatest,
  failureMessage,
  parseSchedule,
  pinProblem,
  runFailure,
  scheduleFailure,
  successIsStale,
  toCron,
} from "./backupSchedule";

describe("schedule presets", () => {
  it("reads daily and weekly crons as presets", () => {
    expect(parseSchedule("0 3 * * *")).toEqual({ kind: "daily", time: "03:00" });
    expect(parseSchedule("30 2 * * sun")).toEqual({ kind: "weekly", day: 0, time: "02:30" });
    expect(parseSchedule("15 22 * * 7")).toEqual({ kind: "weekly", day: 0, time: "22:15" });
    expect(parseSchedule("5 4 * * FRI")).toEqual({ kind: "weekly", day: 5, time: "04:05" });
  });

  it("writes presets as crons", () => {
    expect(toCron({ kind: "daily", time: "03:00" })).toBe("0 3 * * *");
    expect(toCron({ kind: "weekly", day: 3, time: "23:45" })).toBe("45 23 * * 3");
  });

  it("keeps anything else as a custom cron, and round-trips it", () => {
    for (const cron of ["0 */6 * * *", "0 3 1 * *", "0 3 * * 1-5", "15 3,15 * * *"]) {
      const frequency = parseSchedule(cron);
      expect(frequency).toEqual({ kind: "custom", cron });
      expect(toCron(frequency)).toBe(cron);
    }
    expect(toCron(parseSchedule("  0  */6 * *   * "))).toBe("0 */6 * * *");
  });

  it("says the schedule in words", () => {
    expect(describeSchedule("0 3 * * *", "UTC")).toBe("Every day at 03:00 (UTC)");
    expect(describeSchedule("30 2 * * sun", "Europe/Madrid")).toBe("Every Sunday at 02:30 (Europe/Madrid)");
    expect(describeSchedule("0 */6 * * *", "UTC")).toBe("0 */6 * * * (UTC)");
  });
});

const now = Date.parse("2026-12-04T12:00:00Z");
const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const schedule = (over: Partial<BackupSchedule>, successAt: string | null): BackupSchedule =>
  ({
    enabled: true,
    schedule: "0 3 * * *",
    changedAt: hoursAgo(24 * 30),
    lastRun: {
      attemptAt: null,
      successAt,
      successFile: null,
      failureAt: null,
      failureCode: null,
      failureDetail: null,
      consecutiveFailures: 0,
      pruneWarning: null,
    },
    ...over,
  }) as BackupSchedule;

describe("stale success", () => {
  it("warns after about two periods without a success", () => {
    expect(successIsStale(schedule({}, hoursAgo(30)), now)).toBe(false);
    expect(successIsStale(schedule({}, hoursAgo(50)), now)).toBe(true);
    expect(successIsStale(schedule({ schedule: "0 3 * * sun" }, hoursAgo(50)), now)).toBe(false);
    expect(successIsStale(schedule({ schedule: "0 3 * * sun" }, hoursAgo(24 * 15)), now)).toBe(true);
  });

  it("counts from the save when nothing succeeded, and not at all when off", () => {
    expect(successIsStale(schedule({}, null), now)).toBe(true);
    expect(successIsStale(schedule({ changedAt: hoursAgo(5) }, null), now)).toBe(false);
    expect(successIsStale(schedule({ enabled: false }, hoursAgo(24 * 30)), now)).toBe(false);
  });
});

it("shows a failure only when it is newer than the last success", () => {
  const run = (failureAt: string | null, successAt: string | null) => ({ ...schedule({}, successAt).lastRun, failureAt });
  expect(failureIsLatest(run(hoursAgo(1), hoursAgo(2)))).toBe(true);
  expect(failureIsLatest(run(hoursAgo(3), hoursAgo(2)))).toBe(false);
  expect(failureIsLatest(run(hoursAgo(3), null))).toBe(true);
  expect(failureIsLatest(run(null, null))).toBe(false);
});

it("maps failure codes, and an unknown one generically", () => {
  expect(failureMessage("directory-missing")).toMatch(/does not exist/);
  expect(failureMessage("no-passphrase")).toMatch(/No passphrase is stored/);
  expect(failureMessage("not-mounted")).toMatch(/not mounted/);
  expect(failureMessage("not-responding")).toMatch(/did not answer/);
  expect(failureMessage("not-responding")).toMatch(/^The destination did not answer/);
  expect(failureMessage("no-credentials")).toMatch(/No S3 secret key is stored/);
  expect(failureMessage("auth-failed")).toMatch(/refused the credentials/);
  expect(failureMessage("bucket-missing")).toMatch(/bucket does not exist/);
  expect(failureMessage("unreachable")).toMatch(/could not be reached, or TLS failed/);
  expect(failureMessage("upload-failed")).toMatch(/Sending the backup to the bucket failed/);
  expect(failureMessage("unexpected")).toMatch(/server's log/);
  expect(failureMessage("something-new")).toBe("The backup failed.");
});

it("maps errors by status", () => {
  const refused = (status: number, title = "Server words.") => new ApiError(status, { status, title }, "");
  expect(scheduleFailure(refused(403))).toBe("The password is wrong.");
  expect(scheduleFailure(refused(400, "The schedule runs more than once an hour."))).toBe("The schedule runs more than once an hour.");
  expect(scheduleFailure(refused(429))).toMatch(/Wait a minute/);
  expect(runFailure(refused(409))).toMatch(/A backup is being written/);
  expect(runFailure(refused(400))).toMatch(/Save the schedule with a passphrase first/);
  expect(backupFailure(refused(409))).toMatch(/Another backup is being written/);
});

describe("S3 settings as typed", () => {
  it("needs an http or https endpoint", () => {
    expect(endpointProblem("")).toMatch(/Give the S3 endpoint/);
    expect(endpointProblem("nas.home.arpa:9000")).toMatch(/http or https URL/);
    expect(endpointProblem("ftp://nas.home.arpa")).toMatch(/http or https URL/);
    expect(endpointProblem("https://s3.example.com")).toBeNull();
    expect(endpointProblem(" http://nas.home.arpa:9000 ")).toBeNull();
  });

  it("takes a pin of 64 hex digits, with colons, on https only", () => {
    const pin = "AB:".repeat(31) + "AB";
    expect(pinProblem("", "http://nas")).toBeNull();
    expect(pinProblem(pin, "https://nas")).toBeNull();
    expect(pinProblem("ab".repeat(32), "https://nas")).toBeNull();
    expect(pinProblem("abc", "https://nas")).toMatch(/64 hex digits/);
    expect(pinProblem(pin, "http://nas")).toBe("A certificate pin needs an https endpoint.");
  });

  it("names the endpoint by its host", () => {
    expect(endpointHost("https://minio.home.arpa:9000")).toBe("minio.home.arpa:9000");
    expect(endpointHost("not a url")).toBe("not a url");
  });
});

describe("the body of a save", () => {
  const saved = {
    ...schedule({ timezone: "Europe/Madrid", includeSecrets: false, keep: 9, destinationKind: "s3" }, null),
    s3: { endpoint: "https://minio:9000", region: "us-east-1", bucket: "b", prefix: "p/", pathStyle: true, accessKeyId: "k", secretKeySet: true, certificateSha256: null, deleteOld: false, insecure: false },
  } as BackupSchedule;

  it("sends every field as the server last reported it, with the password, and only the part that changed", () => {
    expect(scheduleBody(saved, "pw", { destinationKind: "directory" })).toEqual({
      enabled: true,
      schedule: "0 3 * * *",
      timezone: "Europe/Madrid",
      includeSecrets: false,
      keep: 9,
      destinationKind: "directory",
      password: "pw",
    });
    expect(scheduleBody(saved, "pw", { keep: 30, enabled: false })).toMatchObject({ keep: 30, enabled: false, destinationKind: "s3" });
  });

  it("sends a passphrase only when one was typed, and the bucket only when it is being saved", () => {
    expect(scheduleBody(saved, "pw", { passphrase: "" })).not.toHaveProperty("passphrase");
    expect(scheduleBody(saved, "pw", { passphrase: "a long passphrase" })).toMatchObject({ passphrase: "a long passphrase" });
    expect(scheduleBody(saved, "pw", {})).not.toHaveProperty("s3");
    const s3 = s3Update(s3Form(saved.s3), "");
    expect(s3).toEqual({ endpoint: "https://minio:9000", region: "us-east-1", bucket: "b", prefix: "p/", pathStyle: true, accessKeyId: "k", secretKey: null, certificateSha256: null, deleteOld: false });
    expect(scheduleBody(saved, "pw", { s3 })).toMatchObject({ s3, destinationKind: "s3" });
  });

  it("sends this browser's zone, not UTC, while the schedule was never saved", () => {
    const fresh = { ...saved, timezone: "UTC", changedAt: null } as BackupSchedule;
    expect(scheduleBody(fresh, "pw", {}).timezone).toBe(browserTimeZone());
    expect(scheduleBody(fresh, "pw", { timezone: "Asia/Tokyo" }).timezone).toBe("Asia/Tokyo");
  });

  it("names a place in use only once the schedule was saved", () => {
    expect(placeInUse(saved)).toBe("s3");
    expect(placeInUse({ ...saved, destinationKind: "directory" })).toBe("directory");
    expect(placeInUse({ ...saved, changedAt: null })).toBeNull();
  });
});
