// A mock of Octopushy's API for UI work: realistic data, no backend, database or agent. See README.md.
// Run it with `just mock`, or `node mock/server.ts` from frontend/ (MOCK_PORT sets the port).
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type {
  Agent, AuthState, BackupSchedule, Change, ChangePreview, CreatedToken, DraftValidation, InstallationTrust, LogChunk, Problem, Repository, RunDetail,
  SnippetAccess,
} from "../src/api/types.ts";
import { builtInIcon, builtInNames } from "./builtinIcons.ts";
import * as data from "./data.ts";
import {
  Refused, approve, cancel, forceStop, headCommit, hex, isFinished, logChunk, reject, resources, runDiffs, runs, startRun, summary, type Resource,
} from "./runs.ts";
import { uptime } from "./uptime.ts";

const port = Number(process.env.MOCK_PORT ?? 18280);
// MOCK_SETUP=1 starts as a new installation, on the setup page, with no one signed in.
let setupRequired = process.env.MOCK_SETUP === "1";
let user: string | null = setupRequired ? null : "ops";
/** After a restore the server stops and starts again: until then it does not answer. */
let restartingUntil = 0;

// Routing

interface Request {
  params: Record<string, string>;
  query: URLSearchParams;
  body: Record<string, unknown>;
  /** The body as sent, and its Content-Type, for an upload. */
  raw: Buffer;
  type: string;
  /** The full Content-Type, with a multipart form's boundary. */
  contentType: string;
  headers: IncomingHttpHeaders;
}

/** A reply with a status other than 200, or no body. */
class Reply {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body?: unknown) {
    this.status = status;
    this.body = body;
  }
}

/** A reply that is a file, not JSON; with a name, a download. */
class FileReply {
  readonly type: string;
  readonly bytes: Uint8Array | string;
  readonly name: string | null;
  constructor(type: string, bytes: Uint8Array | string, name: string | null = null) {
    this.type = type;
    this.bytes = bytes;
    this.name = name;
  }
}

const problem = (status: number, title: string) => new Reply(status, { status, title } satisfies Problem);
const notFound = (what: string) => problem(404, `The ${what} does not exist.`);

type Handler = (request: Request) => unknown;
const routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler }[] = [];

function on(method: string, path: string, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/\{(\w+)\}/g, (_, key: string) => {
    keys.push(key);
    return "([^/]+)";
  })}$`);
  routes.push({ method, pattern, keys, handler });
}

const resourceById = (id: string) => Object.values(resources).find((r) => r.id === id) as Resource | undefined;
const runById = (id: string) => runs.find((r) => r.run.id === id);
const started = (runId: string) => ({ runId });

// Account

const authState = (): AuthState => ({ setupRequired, authenticated: user !== null, username: user });
on("GET", "/api/auth/state", () => (Date.now() < restartingUntil ? problem(503, "The server is starting.") : authState()));
// Any user name and password sign in.
const signIn = ({ body }: Request) => {
  user = String(body.username || "ops");
  setupRequired = false;
  return authState();
};
on("POST", "/api/auth/login", signIn);
on("POST", "/api/auth/setup", signIn);
on("POST", "/api/auth/logout", () => {
  user = null;
});
on("GET", "/api/auth/operator-tokens", () => data.operatorTokens);
on("POST", "/api/auth/operator-tokens", ({ body }) => {
  const days = Number(body.expiresInDays ?? 30);
  const token = { id: `op-${data.operatorTokens.length + 1}`, name: String(body.name), createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(), revokedAt: null };
  data.operatorTokens.push(token);
  return { id: token.id, token: `octo_op_${hex(token.id, 40)}`, expiresAt: token.expiresAt };
});
on("DELETE", "/api/auth/operator-tokens/{id}", ({ params }) => {
  const token = data.operatorTokens.find((t) => t.id === params.id);
  if (!token) return notFound("token");
  token.revokedAt = new Date().toISOString();
});

// Backups: a small fake file to download, and a canned restore. See README.md.

const unsettledRuns = () =>
  runs.filter((r) => !isFinished(r.run.status)).map(({ run }) => ({
    id: run.id, number: run.number, status: run.status, operation: run.operation, resource: run.address,
  }));
on("GET", "/api/system/backup", () => ({ secretEntries: 14, systemKeys: 9, agents: 4, unsettledRuns: unsettledRuns() }));
on("POST", "/api/system/backup", ({ body }) => {
  if (body.password === "wrong") return problem(403, "The password is wrong.");
  if (backupSchedule.running) return problem(409, "A backup is being written. Try again once it is done.");
  if (String(body.passphrase ?? "").length < 12) return problem(400, "Use a passphrase of at least 12 characters.");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return new FileReply("application/octet-stream", "OPYB mock backup: not a real one.\n", `octopushy-${stamp}.opyb`);
});
// Scheduled backups to a NAS share, set and working, with a failure three days ago. MOCK_BACKUP_DESTINATION picks another
// start: `missing`, the share not mounted, with two failures in a row and no file written since; `s3`, a bucket that
// answers; `s3-auth-failed`, a bucket that refuses the access key, with two failures in a row; `s3-http`, a bucket on plain
// http whose last run could not delete old backups. Saved S3 settings decide how the bucket answers: no secret key, a host
// with `down` in it, an access key ID starting with `wrong` or a bucket with `missing` in it fail as the server would.
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const installationId = "7f3c9a2e5b1d";
const backupFile = (hours: number, size: number) => {
  const at = hoursAgo(hours);
  return { name: `octopushy-${installationId}-${at.replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}.opyb`, size, modifiedAt: at };
};
const mockDestination = process.env.MOCK_BACKUP_DESTINATION ?? "";
const destinationMissing = mockDestination === "missing";
const failing = destinationMissing || mockDestination === "s3-auth-failed";
/** Today at 02:00 UTC, as many hours ago as that is; 03:00 in Madrid. */
const sinceLastRun = (Date.now() / 3_600_000 - 2) % 24;
const ownFiles = [0, 1, 2, 3, 4, 5].map((day) => backupFile(sinceLastRun + 24 * day + (failing ? 72 : 0), 4_812_000 - day * 21_000));
const backupDirectory = "/var/lib/octopushy-backups";
const s3Start: BackupSchedule["s3"] =
  mockDestination === "s3-http"
    ? { endpoint: "http://nas.home.arpa:9000", region: "us-east-1", bucket: "octopushy-lock", prefix: "octopushy/", pathStyle: true,
        accessKeyId: "octopushy-backups", secretKeySet: true, certificateSha256: null, deleteOld: true, insecure: true }
    : mockDestination.startsWith("s3")
      ? { endpoint: "https://minio.home.arpa:9000", region: "us-east-1", bucket: "octopushy-backups", prefix: "octopushy/", pathStyle: true,
          accessKeyId: mockDestination === "s3-auth-failed" ? "wrong-key" : "octopushy-backups", secretKeySet: true,
          certificateSha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", deleteOld: true, insecure: false }
      : { endpoint: null, region: "us-east-1", bucket: null, prefix: "", pathStyle: true, accessKeyId: null, secretKeySet: false,
          certificateSha256: null, deleteOld: true, insecure: false };
/** This installation's files at each destination: switching back and forth shows what each holds. */
const backupFiles: Record<string, BackupSchedule["files"]> = {
  directory: destinationMissing ? [] : mockDestination.startsWith("s3") ? ownFiles.slice(3) : ownFiles,
  s3: mockDestination.startsWith("s3") ? ownFiles : [],
};
const backupSchedule: BackupSchedule = {
  enabled: true, schedule: "0 3 * * *", timezone: "Europe/Madrid", includeSecrets: true, keep: 14, passphraseSet: true,
  changedAt: hoursAgo(24 * 9), changedBy: "ops", nextRunAt: hoursAgo(sinceLastRun - 24), running: false,
  lastRun: destinationMissing
    ? { attemptAt: hoursAgo(sinceLastRun), successAt: ownFiles[0].modifiedAt, successFile: ownFiles[0].name, failureAt: hoursAgo(sinceLastRun),
        failureCode: "not-mounted", failureDetail: "The share is not mounted: .octopushy-backup-destination is absent.", consecutiveFailures: 2,
        pruneWarning: null }
    : mockDestination === "s3-auth-failed"
      ? { attemptAt: hoursAgo(sinceLastRun), successAt: ownFiles[0].modifiedAt, successFile: ownFiles[0].name, failureAt: hoursAgo(sinceLastRun),
          failureCode: "auth-failed", failureDetail: "minio.home.arpa:9000 does not know the access key (InvalidAccessKeyId).", consecutiveFailures: 2,
          pruneWarning: null }
      : { attemptAt: hoursAgo(sinceLastRun), successAt: ownFiles[0].modifiedAt, successFile: ownFiles[0].name, failureAt: hoursAgo(sinceLastRun + 72),
          failureCode: "write-failed", failureDetail: "No space left on device", consecutiveFailures: 0,
          pruneWarning: mockDestination === "s3-http" ? lockedPrune([ownFiles[4].name, ownFiles[5].name]) : null },
  destinationKind: mockDestination.startsWith("s3") ? "s3" : "directory",
  s3: s3Start,
  // Looked at for each answer: see scheduleNow.
  destination: { kind: "directory", location: backupDirectory, directory: backupDirectory, endpoint: null, label: null, state: "available",
    detail: null, freeBytes: null },
  files: [],
  otherFiles: 0,
  installationId,
};
function lockedPrune(names: string[]) {
  return `${names.length} old backups could not be deleted (AccessDenied), as without permission to delete: ${names.join(", ")}. `
    + "Let the bucket's lifecycle delete them, or turn off deleting old backups.";
}
/** How the destination answers now, and why a backup would fail there; null when it would not. */
function lookAtDestination(): { destination: BackupSchedule["destination"]; failure: { code: string; detail: string } | null } {
  if (backupSchedule.destinationKind !== "s3") {
    return destinationMissing
      ? { destination: { kind: "directory", location: backupDirectory, directory: backupDirectory, endpoint: null,
          label: "nfs nas.home.arpa:/export/octopushy", state: "missing", detail: `${backupDirectory} does not exist.`, freeBytes: null },
        failure: { code: "not-mounted", detail: `${backupDirectory} does not exist.` } }
      : { destination: { kind: "directory", location: backupDirectory, directory: backupDirectory, endpoint: null,
          label: "nfs nas.home.arpa:/export/octopushy", state: "available", detail: null, freeBytes: 1_288_490_188_800 }, failure: null };
  }
  const s3 = backupSchedule.s3;
  const host = (() => {
    try {
      return new URL(s3.endpoint ?? "").host;
    } catch {
      return s3.endpoint ?? "";
    }
  })();
  const location = `s3://${s3.bucket}/${s3.prefix}`;
  const answer = (state: string, failure: { code: string; detail: string } | null) =>
    ({ destination: { kind: "s3", location, directory: null, endpoint: s3.endpoint, label: null, state, detail: failure?.detail ?? null, freeBytes: null },
      failure });
  if (!s3.secretKeySet)
    return answer("error", { code: "no-credentials", detail: "No S3 secret key is stored, as after restoring a backup without secrets. Enter it with the schedule." });
  if (host.includes("down")) return answer("error", { code: "unreachable", detail: `Nothing answers at ${host}: the connection was refused.` });
  if (s3.accessKeyId?.startsWith("wrong")) return answer("error", { code: "auth-failed", detail: `${host} does not know the access key (InvalidAccessKeyId).` });
  if (s3.bucket?.includes("missing")) return answer("missing", { code: "bucket-missing", detail: `The bucket ${s3.bucket} does not exist at ${host}.` });
  return answer("available", null);
}
/** The schedule with its destination as it answers now, as the server returns it after a GET or a save. */
function scheduleNow(): BackupSchedule {
  const { destination } = lookAtDestination();
  const available = destination.state === "available";
  const kind = backupSchedule.destinationKind;
  return { ...backupSchedule, destination, files: available ? backupFiles[kind] : [], otherFiles: available ? 3 : 0 };
}
on("GET", "/api/system/backup/schedule", scheduleNow);
on("PUT", "/api/system/backup/schedule", ({ body }) => {
  if (body.password === "wrong" || !body.password) return problem(403, "The password is wrong.");
  const cron = String(body.schedule ?? "").trim().split(/\s+/);
  if (cron.length !== 5) return problem(400, "The schedule is not five cron fields.");
  // A rough copy of the server's rule: one minute of the hour, so never more than once an hour.
  if (!/^\d{1,2}$/.test(cron[0]) || Number(cron[0]) > 59) return problem(400, "The schedule runs more than once an hour.");
  const timezone = String(body.timezone ?? "UTC");
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    return problem(400, `${timezone} is not a time zone.`);
  }
  const keep = Number(body.keep);
  if (!Number.isInteger(keep) || keep < 1 || keep > 365) return problem(400, "Keep from 1 to 365 backups.");
  const passphrase = typeof body.passphrase === "string" ? body.passphrase : null;
  if (passphrase !== null && passphrase.length < 12) return problem(400, "Use a passphrase of at least 12 characters.");
  if (body.enabled && !backupSchedule.passphraseSet && passphrase === null) return problem(400, "Set a passphrase to turn the schedule on.");
  const kind = body.destinationKind == null ? backupSchedule.destinationKind : String(body.destinationKind);
  if (kind !== "directory" && kind !== "s3") return problem(400, "The destination is directory or s3.");
  // As on the server: given, the S3 settings replace all of them, and a secret key left out keeps the stored one.
  let s3 = backupSchedule.s3;
  if (body.s3 && typeof body.s3 === "object") {
    const given = body.s3 as Record<string, unknown>;
    const text = (key: string) => (typeof given[key] === "string" ? (given[key] as string).trim() : "");
    const endpoint = text("endpoint").replace(/\/+$/, "");
    if (!endpoint) return problem(400, "Give the S3 endpoint, such as https://s3.example.com or http://nas.home.arpa:9000.");
    if (!/^https?:\/\/[^/@?#]+$/.test(endpoint)) return problem(400, "The endpoint must be an http or https URL, such as https://s3.example.com.");
    const bucket = text("bucket");
    if (!bucket) return problem(400, "Give the bucket's name.");
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket))
      return problem(400, "That is not a bucket name: use 3 to 63 lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit.");
    const accessKeyId = text("accessKeyId");
    if (!accessKeyId) return problem(400, "Give the access key ID.");
    const pin = text("certificateSha256").replace(/:/g, "").toLowerCase();
    if (pin && !/^[0-9a-f]{64}$/.test(pin)) return problem(400, "The certificate's SHA-256 is 64 hex digits, with or without colons between pairs.");
    if (pin && !endpoint.startsWith("https:")) return problem(400, "A certificate pin needs an https endpoint.");
    const prefix = text("prefix").replace(/^\/+/, "");
    const secretKeyGiven = typeof given.secretKey === "string" && given.secretKey !== "";
    s3 = {
      endpoint, region: text("region") || "us-east-1", bucket, prefix: prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix,
      pathStyle: given.pathStyle !== false, accessKeyId, secretKeySet: backupSchedule.s3.secretKeySet || secretKeyGiven,
      certificateSha256: pin || null, deleteOld: given.deleteOld !== false, insecure: endpoint.startsWith("http:"),
    };
  }
  if (kind === "s3") {
    if (!s3.endpoint || !s3.bucket || !s3.accessKeyId) return problem(400, "Give the S3 endpoint, bucket and access key ID to write backups to a bucket.");
    if (!s3.secretKeySet) return problem(400, "Give the S3 secret key: none is stored yet.");
  }
  Object.assign(backupSchedule, {
    enabled: Boolean(body.enabled), schedule: cron.join(" "), timezone, includeSecrets: Boolean(body.includeSecrets), keep,
    passphraseSet: backupSchedule.passphraseSet || passphrase !== null, changedAt: new Date().toISOString(), changedBy: user,
    destinationKind: kind, s3,
  });
  return scheduleNow();
});
on("POST", "/api/system/backup/schedule/run", () => {
  if (!backupSchedule.passphraseSet) return problem(400, "Save the schedule with a passphrase first.");
  if (backupSchedule.running) return problem(409, "A backup is being written. Try again once it is done.");
  backupSchedule.running = true;
  backupSchedule.lastRun.attemptAt = new Date().toISOString();
  setTimeout(() => {
    backupSchedule.running = false;
    const now = new Date().toISOString();
    const { failure } = lookAtDestination();
    if (failure) {
      Object.assign(backupSchedule.lastRun, { failureAt: now, failureCode: failure.code, failureDetail: failure.detail,
        consecutiveFailures: backupSchedule.lastRun.consecutiveFailures + 1 });
      return;
    }
    const kind = backupSchedule.destinationKind;
    const file = backupFile(0, 4_830_000);
    const all = [file, ...backupFiles[kind]];
    const deleting = kind === "directory" || backupSchedule.s3.deleteOld;
    // A bucket with lock in its name refuses deletes, as one does to a key without permission to delete.
    const locked = kind === "s3" && backupSchedule.s3.bucket?.includes("lock");
    const old = deleting ? all.slice(backupSchedule.keep) : [];
    backupFiles[kind] = locked || !deleting ? all : all.slice(0, backupSchedule.keep);
    Object.assign(backupSchedule.lastRun, { successAt: now, successFile: file.name, consecutiveFailures: 0,
      pruneWarning: locked && old.length > 0 ? lockedPrune(old.map((f) => f.name)) : null });
  }, 5_000);
  return new Reply(202);
});

const backupProblem = (status: number, kind: string, title: string) =>
  new Reply(status, { status, title, type: `urn:octopushy:backup:${kind}` } satisfies Problem);
// As on the server: gone once there is an account, the setup code in a header, and the passphrase before the file.
on("POST", "/api/setup/restore", async ({ raw, contentType, type, headers }) => {
  if (!setupRequired) return new Reply(404);
  if (!String(headers["x-octopushy-setup-code"] ?? "").trim()) return problem(403, "The setup code is wrong.");
  if (type !== "multipart/form-data") return problem(415, "Send the passphrase and the file as multipart/form-data.");
  const form = await new Response(new Uint8Array(raw), { headers: { "content-type": contentType } }).formData();
  if ([...form.keys()].join(",") !== "passphrase,file") return problem(400, "Send the passphrase field first and then the file, as multipart/form-data.");
  const file = form.get("file");
  const passphrase = String(form.get("passphrase") ?? "");
  if (!(file instanceof Blob) || !(file as File).name.endsWith(".opyb")) return backupProblem(400, "not-a-backup", "The file is not an Octopushy backup.");
  if (passphrase === "wrong") return backupProblem(400, "wrong-passphrase", "The passphrase does not open the file.");
  setupRequired = false;
  user = null;
  restartingUntil = Date.now() + 4_000;
  const taken = new Date(Date.now() - 2 * 86_400_000).toISOString();
  return {
    createdAt: taken, appVersion: "0.12.1", createdBy: "ops", includesSecrets: !passphrase.includes("nosecrets"),
    omittedKeys: passphrase.includes("nosecrets") ? ["proxmox/pve01/api-token", "apps/outline/env", "system/agent-ca/key", "system/git/credential"] : [],
    counts: { users: 1, "store-entries": 112, "tofu-states": 9, agents: 4, resources: 21 },
    unsettledRuns: unsettledRuns().slice(0, 2),
  };
});

// Reads of the lab

on("GET", "/api/overview", data.overview);
on("GET", "/api/inventory", data.inventory);
on("GET", "/api/uptime", () => uptime(data.inventory()));
// A page at a time, newest first, with the server's filters: before/after bound the ids, kind keeps those named, q looks
// in the title and body ignoring case. nextBefore is the next page's `before`, or null.
const notificationKinds = ["check-down", "check-up", "run-approval", "run-failed", "run-uncertain", "agent-offline", "agent-online", "agent-update-failed", "backup-created", "system-restored", "backup-failed", "backup-schedule-changed"];
on("GET", "/api/notifications", ({ query }) => {
  const take = query.has("limit") ? Number(query.get("limit")) : 50;
  if (!Number.isInteger(take) || take < 1 || take > 200) return problem(400, "List between 1 and 200 notifications at a time.");
  const kinds = query.getAll("kind").filter(Boolean);
  if (kinds.some((k) => !notificationKinds.includes(k))) return problem(400, `A kind is one of ${notificationKinds.join(", ")}.`);
  const text = (query.get("q") ?? "").trim().toLowerCase();
  if (text.length > 200) return problem(400, "Search for at most 200 characters.");
  const before = query.has("before") ? Number(query.get("before")) : Infinity;
  const after = query.has("after") ? Number(query.get("after")) : -Infinity;
  const found = data.notifications.filter((n) =>
    n.id < before && n.id > after && (kinds.length === 0 || kinds.includes(n.kind)) &&
    (!text || n.title.toLowerCase().includes(text) || (n.body ?? "").toLowerCase().includes(text)));
  const items = found.slice(0, take);
  return { items, nextBefore: found.length > take ? items[items.length - 1].id : null };
});
// Mock only: adds `count` notifications, to see them pop up. See README.md.
on("POST", "/api/mock/notifications", ({ query }) => {
  for (let i = 0; i < (Number(query.get("count")) || 1); i++) data.notify();
});
// The webhook: the URL is never kept, only its host, as on the server; a test event "fails" for a host with "down" in it.
on("GET", "/api/notifications/webhook", () => data.webhook);
on("PUT", "/api/notifications/webhook", ({ body }) => {
  const url = typeof body.url === "string" ? body.url.trim() : null;
  let host: string | null = null;
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return problem(400, "A webhook URL starts with https://.");
      if (parsed.username || parsed.password) return problem(400, "A webhook URL carries no user name or password.");
      host = parsed.hostname;
    } catch {
      return problem(400, "The webhook URL is not an absolute URL.");
    }
  } else if (!data.webhook.configured) return problem(400, "Set the webhook's URL first.");
  if (Array.isArray(body.kinds)) data.webhook.kinds = body.kinds as string[];
  if (host) Object.assign(data.webhook, { configured: true, enabled: true, host, stoppedAt: null });
  return { webhook: data.webhook, secret: host ? `whsec_${hex(`${host}-${Date.now()}`, 43)}` : null };
});
on("DELETE", "/api/notifications/webhook", () => {
  Object.assign(data.webhook, { configured: false, enabled: false, host: null, lastAttemptAt: null, lastDelivered: null, lastStatus: null,
    lastResult: null, lastDeliveredAt: null, nextAttemptAt: null, dropped: 0, stoppedAt: null });
  return new Reply(204);
});
on("POST", "/api/notifications/webhook/test", () => {
  if (!data.webhook.configured) return problem(400, "Set the webhook's URL first.");
  return data.webhook.host?.includes("down")
    ? { delivered: false, status: null, result: "Could not connect." }
    : { delivered: true, status: 204, result: "Delivered: HTTP 204." };
});
on("GET", "/api/guests/{id}", ({ params }) => data.guestDetail(params.id) ?? notFound("guest"));
on("GET", "/api/services/{id}", ({ params }) => data.serviceDetail(params.id) ?? notFound("service"));
on("GET", "/api/installations/{id}", ({ params }) => data.installationDetail(params.id) ?? notFound("installation"));
on("GET", "/api/workflows", () => data.workflows);

// Service icons: uploads and choices are kept in memory; the folder's files are drawn from their names, and the built-in
// logos are the real ones.

const serviceExists = (id: string) => Boolean(data.serviceDetail(id));
on("GET", "/api/icons", () => ({ names: data.iconNames, builtIn: builtInNames.filter((n) => !data.iconNames.includes(n)) }));
on("GET", "/api/icons/{name}", ({ params }) => {
  if (data.iconNames.includes(params.name)) return new FileReply("image/svg+xml", data.iconSvg(params.name));
  const logo = builtInIcon(params.name);
  return logo ? new FileReply("image/svg+xml", logo) : notFound("icon");
});
on("GET", "/api/services/{id}/icon", ({ params }) => {
  const own = data.ownIcons.get(params.id);
  return own && "picture" in own ? new FileReply(own.picture.type, own.picture.bytes) : notFound("icon");
});
on("PUT", "/api/services/{id}/icon/picture", ({ params, raw, type }) => {
  if (!serviceExists(params.id)) return notFound("service");
  if (!["image/png", "image/jpeg", "image/webp", "image/svg+xml"].includes(type)) return problem(415, "Send a PNG, JPEG, WebP or SVG image.");
  if (raw.length > 1024 * 1024) return problem(413, "The picture is larger than 1 MiB.");
  data.ownIcons.set(params.id, { picture: { type, bytes: raw, version: Date.now() } });
});
on("PUT", "/api/services/{id}/icon/predefined", ({ params, body }) => {
  if (!serviceExists(params.id)) return notFound("service");
  const name = String(body.name ?? "");
  if (!data.hasIcon(name)) return problem(400, `There is no icon '${name}': it is neither a file of the icons directory nor a built-in logo.`);
  data.ownIcons.set(params.id, { chosen: name });
});
on("DELETE", "/api/services/{id}/icon", ({ params }) => {
  if (!serviceExists(params.id)) return notFound("service");
  data.ownIcons.delete(params.id);
});

// Starting runs: they stay queued, since nothing executes them.

function startFor(id: string, kind: Resource["kind"], operation: string) {
  const resource = resourceById(id);
  if (!resource || resource.kind !== kind) return notFound(kind);
  const busy = runs.find((r) => r.run.resourceId === id && !["succeeded", "failed", "cancelled"].includes(r.run.status));
  if (busy) return problem(409, `Run #${busy.run.number} is still going for ${resource.address}; it has to finish first.`);
  return started(startRun(resource, operation));
}

on("POST", "/api/guests/{id}/plan", ({ params }) => startFor(params.id, "guest", "provision"));
on("POST", "/api/guests/{id}/configure", ({ params }) => startFor(params.id, "guest", "configure"));
on("POST", "/api/guests/{id}/access/rotate", ({ params }) => startFor(params.id, "guest", "rotate-access"));
on("POST", "/api/services/{id}/deploy", ({ params }) => startFor(params.id, "service", "pipeline"));
on("POST", "/api/installations/{id}/observe", () => undefined);
on("POST", "/api/installations/{id}/hosts/{host}/wake", () => ({ agents: 2 }));
on("POST", "/api/installations/{id}/trust", ({ body }) => ({
  endpoints: (body.endpoints as string[]) ?? [], untrusted: [], trustedAt: new Date().toISOString(), trustedBy: user ?? "ops", managementChanged: false,
}) satisfies InstallationTrust);
on("POST", "/api/installations/{id}/snippets-key", () => ({
  publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${hex("snippets", 43)} octopushy-snippets@pve01`, fingerprint: "SHA256:snippets",
  createdAt: new Date().toISOString(), declared: false, datastore: "local", user: "octopushy-snippets",
  hosts: [{ host: "pve01", address: "10.15.60.2", port: 22, hostKeyStore: "proxmox/pve01/host-key", hostKeySet: true }],
  command: "pveum user add octopushy-snippets@pam",
}) satisfies SnippetAccess);

// Runs

on("GET", "/api/runs", ({ query }) => {
  const status = query.get("status");
  const limit = Number(query.get("limit") ?? 100);
  return runs.filter((r) => !status || r.run.status === status).slice(0, limit).map(summary);
});
on("GET", "/api/runs/{id}", ({ params }) => runById(params.id) ?? notFound("run"));
on("GET", "/api/runs/{id}/diff", ({ params }) => (runById(params.id) ? (runDiffs.get(params.id) ?? { groups: [] }) : notFound("run")));
on("POST", "/api/runs/{id}/steps/{stepId}/approve", ({ params, body }) =>
  approve(params.id, params.stepId, user ?? "ops", (body.note as string) ?? null, (body.planSha256 as string) ?? null));
on("POST", "/api/runs/{id}/steps/{stepId}/reject", ({ params, body }) => reject(params.id, params.stepId, user ?? "ops", (body.note as string) ?? null));
on("POST", "/api/runs/{id}/cancel", ({ params }) => cancel(params.id, user ?? "ops"));
on("POST", "/api/runs/{id}/force-stop", ({ params }) => forceStop(params.id, user ?? "ops"));
on("POST", "/api/runs/{id}/close", () => problem(409, "Only a run with an uncertain outcome can be closed."));
on("POST", "/api/runs/{id}/retry-stage", () => undefined);
on("POST", "/api/runs/{id}/run-again", ({ params }) => {
  const detail = runById(params.id) as RunDetail | undefined;
  if (!detail) return notFound("run");
  return startFor(detail.run.resourceId, detail.run.resourceKind as Resource["kind"], detail.run.operation);
});
on("GET", "/api/attempts/{id}/log", ({ params, query }) =>
  (logChunk(params.id, Number(query.get("after") ?? -1), Number(query.get("limit") ?? 2000)) satisfies LogChunk | null) ?? notFound("attempt"));

// Agents

on("GET", "/api/agents", () => data.agents);
on("PATCH", "/api/agents/{id}", ({ params, body }) => {
  const agent = data.agents.find((a) => a.id === params.id);
  if (!agent) return notFound("agent");
  for (const key of ["labels", "maxConcurrency", "disabled", "draining"] as const) {
    if (body[key] !== null && body[key] !== undefined) Object.assign(agent, { [key]: body[key] });
  }
});
on("DELETE", "/api/agents/{id}", ({ params }) => {
  const i = data.agents.findIndex((a) => a.id === params.id);
  if (i < 0) return notFound("agent");
  data.agents.splice(i, 1);
});
// Updates run one at a time, as on the server: the agent is paused while it updates, the others wait in the queue. Its
// setup waits for the agent's own work first, then restarts it; a Revert is an update back to the version from before.
const updateSeconds = Number(process.env.MOCK_UPDATE_SECONDS ?? 8);
const pausedBefore = new Map<string, boolean>();

function startUpdate(agent: Agent) {
  const guest = agent.guest ? resourceById(agent.guest.resourceId) : undefined;
  const runId = guest ? startRun(guest, "configure") : null;
  const revert = agent.update.state === "queued" ? agent.update.revert : false;
  const target = revert ? (agent.update.previousVersion ?? data.latestAgentVersion) : data.latestAgentVersion;
  const previousVersion = revert ? agent.update.previousVersion : agent.version;
  pausedBefore.set(agent.id, agent.draining);
  Object.assign(agent, { draining: true });
  const going = { state: "updating", targetVersion: target, reason: null, changeId: null, runId, previousVersion, canRevert: false, revert };
  agent.update = { ...going, phase: agent.work.length > 0 ? "waiting-for-idle" : "rolling-out" };
  setTimeout(() => {
    agent.update = { ...going, phase: "restarting", deadlineAt: new Date(Date.now() + 30 * 60_000).toISOString() };
  }, (updateSeconds * 1000) / 2);
  setTimeout(() => {
    const run = runs.find((r) => r.run.id === runId);
    if (run) Object.assign(run.run, { status: "succeeded", finishedAt: new Date().toISOString(), waiting: null });
    Object.assign(agent, { version: target, draining: pausedBefore.get(agent.id) ?? false });
    if (agent.guest) agent.guest.declaredVersion = target;
    agent.update = revert
      ? { state: "available", targetVersion: data.latestAgentVersion, reason: null, changeId: null, runId: null, previousVersion, canRevert: false, revert: false }
      : { state: "current", targetVersion: null, reason: null, changeId: null, runId: null, previousVersion, canRevert: !!previousVersion, revert: false };
    const next = data.agents.find((a) => a.update.state === "queued");
    if (next) startUpdate(next);
  }, updateSeconds * 1000);
}

function queueOrStart(agent: Agent, revert: boolean) {
  if (data.agents.some((a) => a.update.state === "updating")) {
    const targetVersion = revert ? (agent.update.previousVersion ?? null) : data.latestAgentVersion;
    agent.update = { ...agent.update, state: "queued", targetVersion, reason: null, failure: null, canRevert: false, revert };
  } else {
    agent.update = { ...agent.update, state: "queued", revert };
    startUpdate(agent);
  }
}

function requestUpdate(agent: Agent): Reply | undefined {
  if (agent.update.state === "current") return problem(409, `${agent.name} already runs the latest version.`);
  if (agent.update.state === "unavailable") return problem(409, agent.update.reason ?? `${agent.name} cannot be updated from here.`);
  if (agent.update.state === "queued" || agent.update.state === "updating") return problem(409, `${agent.name} is already being updated.`);
  queueOrStart(agent, false);
}

on("POST", "/api/agents/{id}/revert", ({ params }) => {
  const agent = data.agents.find((a) => a.id === params.id);
  if (!agent) return notFound("agent");
  if (!agent.update.canRevert) return problem(409, `No version from before an update is recorded for ${agent.name}.`);
  queueOrStart(agent, true);
});
on("POST", "/api/agents/{id}/update", ({ params }) => {
  const agent = data.agents.find((a) => a.id === params.id);
  return agent ? requestUpdate(agent) : notFound("agent");
});
on("DELETE", "/api/agents/{id}/update", ({ params }) => {
  const agent = data.agents.find((a) => a.id === params.id);
  if (!agent) return notFound("agent");
  if (agent.update.state !== "queued") return problem(409, `${agent.name} is not waiting for an update.`);
  agent.update = { state: "available", targetVersion: data.latestAgentVersion, reason: null, changeId: null, runId: null, previousVersion: agent.update.previousVersion, canRevert: !!agent.update.previousVersion, revert: false };
});
on("POST", "/api/agents/update", () => {
  // Never a Revert, and not an agent whose failed update left it on the latest version.
  for (const agent of data.agents.filter((a) => a.update.state === "available" || (a.update.state === "failed" && a.version !== data.latestAgentVersion)))
    requestUpdate(agent);
});
on("GET", "/api/agents/tokens", () => data.tokens);
on("POST", "/api/agents/tokens", ({ body }) => {
  const id = `token-${Date.now()}`;
  const expiresAt = new Date(Date.now() + Number(body.expiresInMinutes ?? 1440) * 60_000).toISOString();
  data.tokens.unshift({ id, name: (body.name as string) ?? null, labels: (body.labels as string[] | undefined) ?? [], createdAt: new Date().toISOString(), expiresAt, usedAt: null, agentId: null });
  const token = `octo_enroll_${hex(id, 32)}`;
  return { id, token, expiresAt, caFingerprint: `SHA256:${hex("agent-ca", 43)}`,
    command: `octopushy agent enroll --server https://octopushy.home.example.org:8443 --token ${token}` } satisfies CreatedToken;
});
on("DELETE", "/api/agents/tokens/{id}", ({ params }) => {
  const i = data.tokens.findIndex((t) => t.id === params.id);
  if (i < 0) return notFound("token");
  data.tokens.splice(i, 1);
});

// The variable store

on("GET", "/api/variables", () => data.variables);
on("GET", "/api/variables/versions", ({ query }) => data.variableVersions(query.get("key") ?? ""));
const now = () => new Date().toISOString();
const findVariable = (key: unknown) => data.variables.entries.find((v) => v.key === key);
/** The version that is active now, or 0 for a key that does not exist yet; as the server compares it. */
const activeNow = (key: string) => (findVariable(key) ? (data.variableActive.get(key) ?? 0) : 0);
function newVersion(key: string, value: string, status: "active" | "candidate", note: unknown) {
  const history = data.variableHistory.get(key) ?? [];
  // A deleted version's number is never given again, as the server numbers them.
  const version = Math.max(history[0]?.version ?? 0, findVariable(key)?.latestVersion ?? 0) + 1;
  const active = status === "active";
  if (active) for (const v of history) if (v.status === "active") v.status = "previous";
  history.unshift({ version, status, createdAt: now(), activatedAt: active ? now() : null, activatedBy: active ? user : null,
    activationNote: active && typeof note === "string" ? note : null, revokedAt: null, revokedBy: null, revocationNote: null, usedBy: [], value });
  data.variableHistory.set(key, history);
  if (active) data.variableActive.set(key, version);
  return version;
}
on("PUT", "/api/variables", ({ body }) => {
  const key = String(body.key);
  const existing = findVariable(key);
  const expected = body.expectedCurrentVersion;
  if (typeof expected === "number" && expected !== activeNow(key)) {
    return problem(409, expected === 0 ? `'${key}' is already set.` : `v${activeNow(key)} of '${key}' became active meanwhile.`);
  }
  const visibility = (body.visibility as string | null) ?? existing?.visibility ?? "secret";
  const mustBePlain = data.variables.missing.some((m) => m.key === key && m.mustBePlain);
  const entry = existing ?? { key, visibility, description: null, version: 0, latestVersion: 0, updatedAt: now(), value: null, usedBy: [], revoked: false, lines: null, newerVersion: null, purgeExcluded: false, mustBePlain };
  entry.description = (body.description as string | null) ?? null;
  if (typeof body.value === "string") {
    entry.visibility = visibility;
    newVersion(key, body.value, "active", body.note);
  }
  if (!existing) data.variables.entries.push(entry);
  data.summarizeVariable(entry);
  data.variables.missing = data.variables.missing.filter((m) => m.key !== key);
});
on("POST", "/api/variables/make-plain", ({ body }) => {
  const key = String(body.key);
  const entry = findVariable(key);
  if (!entry || entry.visibility !== "secret") return problem(400, `'${key}' is not a secret.`);
  if (body.expectedCurrentVersion !== activeNow(key)) return problem(409, `v${activeNow(key)} of '${key}' became active meanwhile.`);
  data.variableHistory.set(key, []);
  entry.visibility = "plain";
  newVersion(key, String(body.value), "active", body.note);
  data.summarizeVariable(entry);
});
on("DELETE", "/api/variables", ({ query }) => {
  const key = query.get("key") ?? "";
  data.variables.entries = data.variables.entries.filter((v) => v.key !== key);
  data.variableActive.delete(key);
});
function copyVariable(body: Record<string, unknown>, move: boolean) {
  const sourceKey = String(body.sourceKey ?? "");
  const targetKey = String(body.targetKey ?? "");
  if (!sourceKey || !targetKey || sourceKey.startsWith("system/") || targetKey.startsWith("system/")) {
    return problem(400, "Use a valid store key outside the reserved system/ scope.");
  }
  if (sourceKey === targetKey) return problem(400, "Choose a different key.");
  const source = findVariable(sourceKey);
  if (!source) return problem(400, `There is no entry '${sourceKey}'.`);
  if (typeof body.expectedCurrentVersion === "number" && body.expectedCurrentVersion !== activeNow(sourceKey)) {
    return problem(409, "The active version changed. Refresh and review before continuing.");
  }
  const active = (data.variableHistory.get(sourceKey) ?? []).find((v) => v.version === data.variableActive.get(sourceKey) && v.status === "active");
  if (!active) return problem(400, `'${sourceKey}' has no active version to ${move ? "move" : "duplicate"}.`);
  if (findVariable(targetKey)) return problem(409, `'${targetKey}' already exists.`);
  if (move && source.usedBy.length > 0) {
    return problem(400, `'${sourceKey}' is still used by ${source.usedBy.join(", ")}. Move it once nothing uses it, or duplicate it instead.`);
  }
  const mustBePlain = data.variables.missing.some((m) => m.key === targetKey && m.mustBePlain);
  const target = {
    key: targetKey,
    visibility: source.visibility,
    description: source.description,
    version: 0,
    latestVersion: 0,
    updatedAt: now(),
    value: null,
    usedBy: [],
    revoked: false,
    lines: null,
    newerVersion: null,
    purgeExcluded: move && source.purgeExcluded,
    mustBePlain,
  };
  newVersion(targetKey, active.value, "active", `${move ? "Moved" : "Duplicated"} from ${sourceKey} v${source.version}.`);
  data.variables.entries.push(target);
  data.summarizeVariable(target);
  data.variables.missing = data.variables.missing.filter((m) => m.key !== targetKey);
  if (move) {
    data.variables.entries = data.variables.entries.filter((v) => v.key !== sourceKey);
    data.variableActive.delete(sourceKey);
  }
  return undefined;
}
on("POST", "/api/variables/duplicate", ({ body }) => copyVariable(body, false));
on("POST", "/api/variables/move", ({ body }) => copyVariable(body, true));
on("POST", "/api/variables/purge", ({ body }) => {
  const named = body.keys as string[];
  const deleted = named.filter((key) => findVariable(key)?.visibility === "secret" && findVariable(key)?.usedBy.length === 0 && !findVariable(key)?.purgeExcluded);
  const kept = named
    .filter((key) => !deleted.includes(key))
    .map((key) => ({
      key,
      reason: findVariable(key)?.purgeExcluded ? `'${key}' is excluded from purge. Include it again to purge it.` : `'${key}' is still used. Delete it once nothing uses it.`,
    }));
  data.variables.entries = data.variables.entries.filter((v) => !deleted.includes(v.key));
  for (const key of deleted) data.variableActive.delete(key);
  return { deleted, kept };
});
on("POST", "/api/variables/purge-exclusion", ({ body }) => {
  const entry = findVariable(body.key as string);
  if (entry) entry.purgeExcluded = body.excluded as boolean;
});
on("POST", "/api/variables/reveal", ({ body }) => ({
  values: (body.keys as string[]).map((key) => {
    const active = (data.variableHistory.get(key) ?? []).find((v) => v.version === data.variableActive.get(key) && v.status === "active");
    return { key, value: active?.value ?? null };
  }),
}));
on("POST", "/api/variables/versions/reveal", ({ body }) => {
  const target = (data.variableHistory.get(String(body.key)) ?? []).find((v) => v.version === body.version);
  return target ? { key: String(body.key), version: target.version, value: target.value } : problem(400, "The selected version does not exist.");
});
on("DELETE", "/api/variables/versions", ({ query }) => {
  const key = query.get("key") ?? "";
  const version = Number(query.get("version"));
  const existing = findVariable(key);
  const history = data.variableHistory.get(key) ?? [];
  if (!existing || !history.some((v) => v.version === version)) return problem(400, "The selected version does not exist.");
  if (version === data.variableActive.get(key)) return problem(400, "The active version cannot be deleted. Make another version active first, or delete the key.");
  data.variableHistory.set(key, history.filter((v) => v.version !== version));
  data.summarizeVariable(existing);
});
on("POST", "/api/variables/candidates", ({ body }) => {
  const existing = findVariable(body.key);
  if (!existing) return notFound("key");
  const version = newVersion(existing.key, String(body.value), "candidate", null);
  data.summarizeVariable(existing);
  return { version };
});
on("POST", "/api/variables/promote", ({ body }) => {
  const existing = findVariable(body.key);
  if (!existing) return notFound("key");
  if (body.expectedCurrentVersion !== activeNow(existing.key)) return problem(409, `v${activeNow(existing.key)} of '${existing.key}' became active meanwhile.`);
  const history = data.variableHistory.get(existing.key) ?? [];
  const target = history.find((v) => v.version === body.version);
  if (!target || target.status === "revoked") return problem(400, `v${String(body.version)} cannot be made active.`);
  for (const v of history) if (v.status === "active") v.status = "previous";
  Object.assign(target, { status: "active", activatedAt: now(), activatedBy: user, activationNote: typeof body.verificationNote === "string" ? body.verificationNote : null });
  data.variableActive.set(existing.key, target.version);
  data.summarizeVariable(existing);
});
on("POST", "/api/variables/revoke", ({ body }) => {
  const existing = findVariable(body.key);
  const target = existing && (data.variableHistory.get(existing.key) ?? []).find((v) => v.version === body.version);
  if (!existing || !target) return notFound("version");
  Object.assign(target, { status: "revoked", revokedAt: now(), revokedBy: user, revocationNote: String(body.reason) });
  data.summarizeVariable(existing);
});

// The lab repository

on("GET", "/api/repository", () => data.repository);
on("PUT", "/api/repository", ({ body }) => Object.assign(data.repository, {
  url: body.url ?? data.repository.url, branch: body.branch ?? data.repository.branch, pollSeconds: body.pollSeconds ?? data.repository.pollSeconds,
  credentialKind: body.credentialKind ?? data.repository.credentialKind, credentialUsername: body.credentialUsername ?? null,
}) satisfies Repository);
// A sync walks its phases over a few seconds. Every other one finds a new commit; the rest find nothing new.
let syncs = 0;
on("POST", "/api/repository/sync", () => {
  if (data.repository.sync) return new Reply(202);
  const found = syncs++ % 2 === 0;
  const startedAt = new Date().toISOString();
  const head = found
    ? { commit: hex(`sync-${syncs}`, 40), subject: "falcon: raise memory to 8 GiB", author: "ops" }
    : { commit: data.repository.revision!.commit, subject: data.repository.revision!.subject, author: data.repository.revision!.author };
  const step = (phase: string, known: boolean) => (data.repository.sync = { phase, startedAt, ...(known ? head : { commit: null, subject: null, author: null }) });
  step("fetch", false);
  setTimeout(() => step("workflows", true), 1_500);
  setTimeout(() => step("validate", true), 2_700);
  setTimeout(() => step("apply", true), 4_200);
  setTimeout(() => {
    if (found) {
      const at = new Date().toISOString();
      data.revisions.unshift({ ...data.revisions[0], id: `revision-sync-${syncs}`, ...head, committedAt: at, loadedAt: at, valid: true, errorCount: 0, warningCount: 0 });
      data.repository.revision = data.revisions[0];
      data.repository.headCommit = head.commit;
    }
    data.repository.lastFetchAt = new Date().toISOString();
    data.repository.sync = null;
  }, 5_000);
  return new Reply(202);
});
on("GET", "/api/repository/revisions", ({ query }) => data.revisions.slice(0, Number(query.get("limit") ?? 50)));
on("GET", "/api/repository/revisions/{id}", ({ params }) => data.revisionDetail(params.id) ?? notFound("revision"));

// Drafts

on("GET", "/api/repository/drafts", () => [...data.drafts.keys()].map((id) => data.draftDetail(id)!.draft));
on("POST", "/api/repository/drafts", ({ body }) => data.draftDetail(data.newDraft(String(body.title || "Untitled draft"))));
on("GET", "/api/repository/drafts/{id}", ({ params }) => data.draftDetail(params.id) ?? notFound("draft"));
on("DELETE", "/api/repository/drafts/{id}", ({ params }) => void data.drafts.delete(params.id));
on("GET", "/api/repository/drafts/{id}/file", ({ params, query }) => data.draftFile(params.id, query.get("path") ?? "") ?? notFound("draft"));
on("POST", "/api/repository/drafts/{id}/changes", ({ params, body }) => {
  if (!data.drafts.has(params.id)) return notFound("draft");
  data.changeDraft(params.id, body.changes as { path: string; content: string | null }[]);
  return data.draftDetail(params.id);
});
on("POST", "/api/repository/drafts/{id}/update", ({ params }) => data.draftDetail(params.id) ?? notFound("draft"));
on("POST", "/api/repository/drafts/{id}/validate", () =>
  ({ comparedWith: headCommit, valid: true, newIssues: [], formatIssues: [] }) satisfies DraftValidation);
on("POST", "/api/repository/drafts/{id}/publish", ({ params }) => {
  const draft = data.drafts.get(params.id);
  if (!draft) return notFound("draft");
  const commit = hex(`published-${params.id}`, 40);
  Object.assign(draft.summary, { status: "published", publishedCommit: commit, publishedAt: new Date().toISOString(), publishedBy: user });
  return { commit, draft: draft.summary };
});

// Changes from forms and the deploy wizard

on("GET", "/api/changes", ({ query }) => {
  const id = query.get("resourceId");
  return data.changes().filter((c) => !id || c.resourceId === id).slice(0, Number(query.get("limit") ?? 20));
});
on("GET", "/api/changes/{id}", ({ params }) => data.changes().find((c) => c.id === params.id) ?? notFound("change"));
on("POST", "/api/changes/{id}/dismiss", ({ params }) => data.changes().find((c) => c.id === params.id) ?? notFound("change"));
on("GET", "/api/changes/form/{resourceId}", ({ params }) => data.changeForm(params.resourceId) ?? notFound("guest or service"));

/** A diff of each section that differs, as YAML-ish JSON lines. */
function sectionDiff(file: string, before: Record<string, unknown>, after: Record<string, unknown>) {
  const lines = [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`];
  for (const key of Object.keys(after)) {
    if (after[key] === null || after[key] === undefined || JSON.stringify(after[key]) === JSON.stringify(before[key])) continue;
    lines.push(`@@ ${key} @@`);
    for (const l of JSON.stringify(before[key] ?? null, null, 2).split("\n")) lines.push(`-${key}: ${l}`);
    for (const l of JSON.stringify(after[key], null, 2).split("\n")) lines.push(`+${key}: ${l}`);
  }
  return lines.join("\n") + "\n";
}

function changePreview(body: Record<string, unknown>): ChangePreview | Reply {
  const form = data.changeForm(String(body.resourceId));
  if (!form) return notFound("guest or service");
  const kind = String(body.kind ?? "edit");
  const subject = kind === "remove" ? `${form.name}: remove` : `${form.name}: edit from the form`;
  return {
    kind, address: form.address, subject, message: `${subject}\n\nOctopushy-Change: <given when committed>\n`, baseCommit: headCommit,
    files: [form.file!],
    diff: kind === "remove" ? `diff --git a/${form.file} b/${form.file}\ndeleted file mode 100644\n` : sectionDiff(form.file!, form as never, body),
    valid: true, issues: [], fieldIssues: [], refused: null,
  };
}

function commit(preview: ChangePreview, resourceId: string | null, resourceKind: string): Change {
  const now = new Date().toISOString();
  const change: Change = {
    id: `change-${data.madeChanges.length + 1}`, kind: preview.kind, resourceKind, resourceId, address: preview.address, author: user ?? "ops",
    message: preview.subject, baseCommit: preview.baseCommit, commit: hex(`commit-${now}`, 40), commitUrl: null, revisionId: null,
    status: "committed", detail: "Committed; the mock server never syncs it, so it stays here.", files: preview.files, runs: [], createdAt: now,
    syncedAt: null, updatedAt: now, final: false, notCommitted: false, cleanupPending: 0,
  };
  data.madeChanges.unshift(change);
  return change;
}

on("POST", "/api/changes/preview", ({ body }) => changePreview(body));
on("POST", "/api/changes", ({ body }) => {
  const preview = changePreview(body);
  if (preview instanceof Reply) return preview;
  return commit(preview, String(body.resourceId), data.changeForm(String(body.resourceId))!.resourceKind);
});

on("GET", "/api/deploy/targets", data.deployTargets);
on("GET", "/api/deploy/vmid", ({ query }) => {
  const from = Number(query.get("from") ?? 100);
  return { installation: query.get("installation") ?? "home/pve01", vmid: data.nextVmid(from), from };
});

function deployPreview(body: Record<string, unknown>): ChangePreview {
  const name = String(body.name);
  const service = body.kind === "create-service";
  const file = service ? `labs/home/proxmox/pve01/guests/${String(body.parent).split("/").pop()}/services/${name}/service.yaml`
    : `labs/home/proxmox/pve01/guests/${name}/guest.yaml`;
  const yaml = service ? ["schemaVersion: 1", `workflow: ${String(body.workflow)}`]
    : ["schemaVersion: 1", "type: vm", `host: ${String(body.host ?? "pve01")}`, `vmid: ${String(body.vmid ?? data.nextVmid(100))}`, `workflow: ${String(body.workflow)}`];
  const subject = `${name}: deploy ${String(body.workflow)} on ${String(body.parent)}`;
  return {
    kind: String(body.kind), address: `${String(body.parent)}/${name}`, subject, message: `${subject}\n\nOctopushy-Change: <given when committed>\n`,
    baseCommit: headCommit, files: [file],
    diff: [`diff --git a/${file} b/${file}`, "new file mode 100644", "--- /dev/null", `+++ b/${file}`, `@@ -0,0 +1,${yaml.length} @@`, ...yaml.map((l) => `+${l}`)].join("\n") + "\n",
    valid: true, issues: [], fieldIssues: [], refused: null, generated: [], nextVmid: null,
    reviewedRelease: `${String(body.workflow)} at ${hex(String(body.workflow), 40)}`, reviewDigest: hex(`review-${name}`),
  };
}

on("POST", "/api/deploy/preview", ({ body }) => deployPreview(body));
on("POST", "/api/deploy", ({ body }) => commit(deployPreview(body), null, body.kind === "create-service" ? "service" : "guest"));

// The server

async function readRaw(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function parseBody(raw: Buffer): Record<string, unknown> {
  const text = raw.toString("utf8");
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function send(response: ServerResponse, status: number, body: unknown) {
  if (body instanceof FileReply) {
    const headers: Record<string, string> = { "content-type": body.type };
    if (body.name) headers["content-disposition"] = `attachment; filename=${body.name}`;
    response.writeHead(status, headers).end(body.bytes);
    return;
  }
  if (body === undefined) {
    response.writeHead(status).end();
    return;
  }
  const problemBody = status >= 400;
  response.writeHead(status, { "content-type": problemBody ? "application/problem+json" : "application/json" }).end(JSON.stringify(body));
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", "http://mock");
  const method = request.method ?? "GET";
  const begin = performance.now();
  let status = 500;
  try {
    const route = routes.map((r) => ({ r, m: r.method === method ? r.pattern.exec(url.pathname) : null })).find((x) => x.m);
    if (!route) {
      status = 404;
      console.log(`  no mock for ${method} ${url.pathname}: add it in mock/server.ts`);
      send(response, 404, { status: 404, title: `The mock server has no route for ${method} ${url.pathname}.` } satisfies Problem);
      return;
    }
    // Every route but the account and setup ones needs a session, as on the real server.
    if (user === null && !url.pathname.startsWith("/api/auth/") && !url.pathname.startsWith("/api/setup/")) {
      status = 401;
      send(response, 401, { status: 401, title: "Sign in to continue." } satisfies Problem);
      return;
    }
    const params = Object.fromEntries(route.r.keys.map((key, i) => [key, decodeURIComponent(route.m![i + 1])]));
    const raw = method === "GET" ? Buffer.alloc(0) : await readRaw(request);
    const contentType = request.headers["content-type"] ?? "";
    const type = contentType.split(";")[0].trim();
    const json = !type.startsWith("image/") && !type.startsWith("multipart/");
    const result = await route.r.handler({ params, query: url.searchParams, body: json ? parseBody(raw) : {}, raw, type, contentType, headers: request.headers });
    const reply = result instanceof Reply ? result : result instanceof FileReply ? new Reply(200, result) : result === undefined ? new Reply(204) : new Reply(200, result);
    status = reply.status;
    send(response, reply.status, reply.body);
  } catch (error) {
    if (error instanceof Refused) {
      status = error.status;
      send(response, status, { status, title: error.message } satisfies Problem);
    } else {
      console.error(error);
      send(response, 500, { status: 500, title: "The mock server failed; see its console." } satisfies Problem);
    }
  } finally {
    console.log(`${method.padEnd(6)} ${url.pathname}${url.search} ${status} ${Math.round(performance.now() - begin)}ms`);
  }
}

createServer((request, response) => void handle(request, response)).listen(port, "127.0.0.1", () => {
  console.log(`Octopushy mock API on http://127.0.0.1:${port} (signed in as ${user}); see frontend/mock/README.md`);
});
