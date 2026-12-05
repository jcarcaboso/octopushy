import { ApiError, errorMessage } from "../api/client";
import type { components } from "../api/schema";
import type { BackupLastRun, BackupSchedule } from "../api/types";

export type { BackupSchedule };
export type ScheduleUpdate = components["schemas"]["BackupScheduleUpdate"];
export type S3Update = components["schemas"]["BackupS3Update"];

/** Where scheduled backups go: the mounted directory, or an S3-compatible bucket. */
export type DestinationKind = "directory" | "s3";
export const destinationKinds: Record<DestinationKind, string> = {
  directory: "NAS directory",
  s3: "S3-compatible storage",
};

/** How often the schedule is asked about while a backup is being written. Tests shorten it. */
export const schedulePoll = { everyMs: 2_000 };

/** Where the NAS share is set up. */
export const nasSetupUrl = "https://github.com/jcarcaboso/octopushy/blob/main/deploy/proxmox/README.md#backups-to-a-nas";

export const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const dayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** A schedule as the form shows it: a preset when the cron is one, else the cron itself. */
export type Frequency =
  | { kind: "daily"; time: string }
  | { kind: "weekly"; day: number; time: string }
  | { kind: "custom"; cron: string };

const pad = (n: number) => String(n).padStart(2, "0");

function day(field: string): number | null {
  if (/^[0-7]$/.test(field)) return Number(field) % 7;
  const index = dayNames.indexOf(field.toLowerCase());
  return index >= 0 ? index : null;
}

/** Reads a five-field cron as daily or weekly at a time when it is one of those, else as custom. */
export function parseSchedule(cron: string): Frequency {
  const text = cron.trim().replace(/\s+/g, " ");
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(text);
  if (match) {
    const minute = Number(match[1]);
    const hour = Number(match[2]);
    if (minute < 60 && hour < 24) {
      const time = `${pad(hour)}:${pad(minute)}`;
      if (match[3] === "*") return { kind: "daily", time };
      const weekday = day(match[3]);
      if (weekday !== null) return { kind: "weekly", day: weekday, time };
    }
  }
  return { kind: "custom", cron: text };
}

/** The cron for a frequency. */
export function toCron(frequency: Frequency): string {
  if (frequency.kind === "custom") return frequency.cron.trim().replace(/\s+/g, " ");
  const [hour, minute] = frequency.time.split(":").map(Number);
  return `${minute} ${hour} * * ${frequency.kind === "daily" ? "*" : frequency.day}`;
}

/** The schedule in words: "Every day at 03:00", "Every Sunday at 02:30", or the cron. */
export function describeSchedule(cron: string, timezone: string): string {
  const frequency = parseSchedule(cron);
  if (frequency.kind === "daily") return `Every day at ${frequency.time} (${timezone})`;
  if (frequency.kind === "weekly") return `Every ${weekdays[frequency.day]} at ${frequency.time} (${timezone})`;
  return `${frequency.cron} (${timezone})`;
}

const DAY = 86_400_000;

/** How long between two runs of a preset; null for a custom cron, which is not worked out here. */
export function periodMs(cron: string): number | null {
  const frequency = parseSchedule(cron);
  if (frequency.kind === "daily") return DAY;
  if (frequency.kind === "weekly") return 7 * DAY;
  return null;
}

/**
 * Whether the last backup that succeeded is older than about two periods of the schedule. For a schedule that has never
 * succeeded, it counts from when the schedule was saved.
 */
export function successIsStale(schedule: BackupSchedule, now = Date.now()): boolean {
  if (!schedule.enabled) return false;
  const period = periodMs(schedule.schedule);
  if (period === null) return false;
  const since = schedule.lastRun.successAt ?? schedule.changedAt;
  if (!since) return false;
  return now - new Date(since).getTime() > 2 * period + 3_600_000;
}

/** Whether the last failure came after the last success, so it is the news. */
export function failureIsLatest(lastRun: BackupLastRun): boolean {
  if (!lastRun.failureAt) return false;
  return !lastRun.successAt || new Date(lastRun.failureAt).getTime() > new Date(lastRun.successAt).getTime();
}

const failures: Record<string, string> = {
  "directory-missing": "The backup directory does not exist. The NAS share may not be mounted.",
  "not-mounted": "The NAS share is not mounted.",
  "not-writable": "The server may not create a file in the backup directory.",
  "no-passphrase": "No passphrase is stored. Save the schedule with one.",
  "write-failed": "Writing the file failed, as on a full disk or a share that went away.",
  "export-failed": "Reading the backup from the database failed.",
  "not-responding": "The destination did not answer in time. The NAS or the S3 endpoint may be down.",
  "no-credentials": "No S3 secret key is stored. Save the schedule with one.",
  "auth-failed": "The bucket refused the credentials. Check the access key, the secret key and the key's policy.",
  "bucket-missing": "The bucket does not exist. Octopushy never creates it.",
  unreachable: "The S3 endpoint could not be reached, or TLS failed. The detail says which.",
  "upload-failed": "Sending the backup to the bucket failed.",
  unexpected: "An unexpected error stopped the backup. The server's log has the details.",
};

export function failureMessage(code: string | null): string {
  return (code && failures[code]) || "The backup failed.";
}

/** How the destination answered, as a badge. */
export const destinationStates: Record<string, { label: string; tone: "success" | "warning" | "danger" }> = {
  available: { label: "Available", tone: "success" },
  missing: { label: "Missing", tone: "danger" },
  "not-writable": { label: "Not writable", tone: "danger" },
  error: { label: "Not answering", tone: "warning" },
};

/** How the destination answered, with a tone; an unknown state as a warning. */
export function destinationState(schedule: BackupSchedule): { label: string; tone: "success" | "warning" | "danger" } {
  const state = schedule.destination.state;
  return destinationStates[state] ?? { label: state, tone: "warning" };
}

/** The host and port of an endpoint URL, or the text itself when it is not one. */
export function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host || endpoint;
  } catch {
    return endpoint;
  }
}

/** What is wrong with an S3 endpoint as typed, before asking the server; null when it looks right. */
export function endpointProblem(endpoint: string): string | null {
  const text = endpoint.trim();
  if (!text) return "Give the S3 endpoint, such as https://s3.example.com.";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "The endpoint must be an http or https URL, such as https://s3.example.com.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "The endpoint must be an http or https URL, such as https://s3.example.com.";
  return null;
}

/** Whether an endpoint as typed is plain http. */
export function isPlainHttp(endpoint: string): boolean {
  return /^http:\/\//i.test(endpoint.trim());
}

/** What is wrong with a certificate pin as typed; null when it is empty or 64 hex digits, colons allowed. */
export function pinProblem(pin: string, endpoint: string): string | null {
  const text = pin.trim();
  if (!text) return null;
  if (!/^[0-9a-f]{64}$/i.test(text.replace(/:/g, ""))) return "The certificate's SHA-256 is 64 hex digits, with or without colons between pairs.";
  if (isPlainHttp(endpoint)) return "A certificate pin needs an https endpoint.";
  return null;
}

/** What went wrong saving the schedule. A 400 is the server's own words: they say which setting it refused. */
export function scheduleFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return errorMessage(error);
  switch (error.status) {
    case 400:
      return errorMessage(error) || "The schedule was not accepted.";
    case 403:
      return "The password is wrong.";
    case 429:
      return "Too many password attempts. Wait a minute and try again.";
    default:
      return errorMessage(error);
  }
}

/** What went wrong starting a backup now. */
export function runFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return errorMessage(error);
  switch (error.status) {
    case 400:
      return "Save the schedule with a passphrase first.";
    case 409:
      return "A backup is being written. Try again once it is done.";
    default:
      return errorMessage(error);
  }
}

/** This browser's time zone, else UTC. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** The IANA time zones this browser knows, with UTC. */
export function timeZones(): string[] {
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return known.includes("UTC") ? known : ["UTC", ...known];
}

/** Whether old backups are left to the bucket's lifecycle rules, so the number to keep has no effect. */
export function keepIgnored(schedule: BackupSchedule): boolean {
  return schedule.destinationKind === "s3" && !schedule.s3.deleteOld;
}

/** Whether a bucket is saved: the server keeps none until one is given. */
export function bucketSaved(schedule: BackupSchedule): boolean {
  return Boolean(schedule.s3.bucket);
}

/**
 * The place scheduled backups go, once the schedule was saved at least once; null before that, when neither place has been
 * chosen yet.
 */
export function placeInUse(schedule: BackupSchedule): DestinationKind | null {
  if (!schedule.changedAt) return null;
  return schedule.destinationKind === "s3" ? "s3" : "directory";
}

/** The time zone to save: the one stored, or this browser's before anything was saved, so a first save does not pin UTC. */
export function zoneToSave(schedule: BackupSchedule): string {
  return schedule.changedAt ? schedule.timezone : browserTimeZone();
}

/** What one saver changes. Everything it leaves out is sent as the server last reported it. */
export interface ScheduleChange {
  enabled?: boolean;
  schedule?: string;
  timezone?: string;
  includeSecrets?: boolean;
  keep?: number;
  /** A new passphrase; empty or left out keeps the stored one. */
  passphrase?: string;
  destinationKind?: DestinationKind;
  /** The bucket's settings, given only when they are being saved. */
  s3?: S3Update;
}

/**
 * The body of the one PUT that saves the schedule. The server needs every field, so each saver (the plan, the bucket,
 * "Send scheduled backups here") changes its own part and sends the rest unchanged.
 */
export function scheduleBody(current: BackupSchedule, password: string, change: ScheduleChange): ScheduleUpdate {
  const { passphrase, s3, ...rest } = change;
  return {
    enabled: current.enabled,
    schedule: current.schedule,
    timezone: zoneToSave(current),
    includeSecrets: current.includeSecrets,
    keep: current.keep,
    destinationKind: current.destinationKind === "s3" ? "s3" : "directory",
    ...rest,
    password,
    ...(passphrase ? { passphrase } : {}),
    ...(s3 ? { s3 } : {}),
  };
}

/** The S3 settings as the form holds them: text where the API has null. */
export interface S3Form {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
  accessKeyId: string;
  certificateSha256: string;
  deleteOld: boolean;
}

export function s3Form(s3: BackupSchedule["s3"]): S3Form {
  return {
    endpoint: s3.endpoint ?? "",
    region: s3.region,
    bucket: s3.bucket ?? "",
    prefix: s3.prefix,
    pathStyle: s3.pathStyle,
    accessKeyId: s3.accessKeyId ?? "",
    certificateSha256: s3.certificateSha256 ?? "",
    deleteOld: s3.deleteOld,
  };
}

/** The S3 settings to send. Given, they replace all of them; an empty secret key keeps the stored one. */
export function s3Update(form: S3Form, secretKey: string): S3Update {
  return {
    endpoint: form.endpoint.trim(),
    region: form.region.trim() || null,
    bucket: form.bucket.trim(),
    prefix: form.prefix.trim(),
    pathStyle: form.pathStyle,
    accessKeyId: form.accessKeyId.trim(),
    secretKey: secretKey || null,
    certificateSha256: form.certificateSha256.trim() || null,
    deleteOld: form.deleteOld,
  };
}

/** Whether a password prompt should stay open on this error: a wrong password, or too many attempts. */
export function passwordRefused(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 429);
}
