import { ApiError, errorMessage } from "../api/client";

/** The shortest passphrase the server accepts for a backup. */
export const minPassphrase = 12;

export const fallbackBackupName = "octopushy-backup.opyb";

/** How often the page asks whether the server is back after a restore, and when it stops asking. Tests shorten them. */
export const restartPoll = { everyMs: 1_500, giveUpMs: 120_000 };

/** The file name a Content-Disposition header gives, without any path; the fallback when it gives none. */
export function attachmentName(header: string | null, fallback = fallbackBackupName): string {
  if (!header) return fallback;
  let name: string | null = null;
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (encoded) {
    try {
      name = decodeURIComponent(encoded[1].trim());
    } catch {
      name = null;
    }
  }
  if (!name) {
    const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/.exec(header);
    name = plain ? (plain[2] ?? plain[1]).trim() : null;
  }
  const base = name?.split(/[/\\]/).pop()?.trim();
  return base ? base : fallback;
}

/** What went wrong when taking a backup, by status. */
export function backupFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return errorMessage(error);
  switch (error.status) {
    case 400:
      return `The passphrase is too short. Use at least ${minPassphrase} characters.`;
    case 401:
      return "Your session ended. Sign in again.";
    case 403:
      return "The password is wrong.";
    case 409:
      return "Another backup is being written. Wait for it to finish and try again.";
    case 429:
      return "Too many password attempts. Wait a minute and try again.";
    default:
      return errorMessage(error);
  }
}

const restoreTypes: Record<string, string> = {
  "urn:octopushy:backup:wrong-passphrase": "The passphrase does not open this backup.",
  "urn:octopushy:backup:not-a-backup": "This file is not an Octopushy backup.",
  "urn:octopushy:backup:damaged-header": "The file is damaged: its header does not match its checksum.",
  "urn:octopushy:backup:truncated": "The file is cut short. Copy it again from where it is kept.",
  "urn:octopushy:backup:corrupt": "The file is damaged: a part of it does not match what it should hold.",
  "urn:octopushy:backup:newer-format":
    "A later Octopushy release made this backup. Restore it with that release or a later one.",
  "urn:octopushy:backup:not-empty":
    "This installation already has an account or data of its own. A backup restores only into a new installation.",
};

/** What went wrong with a restore, by the problem's type, else by status. */
export function restoreFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return errorMessage(error);
  const type = error.problem?.type;
  if (type && restoreTypes[type]) return restoreTypes[type];
  switch (error.status) {
    case 400:
    case 415:
      // An upload the server could not read as a backup form; its words are about the request, not the file.
      return "The upload was not accepted. Choose the file again and try again.";
    case 403:
      return "The setup code is wrong.";
    case 404:
      return "Setup is already done. Sign in instead.";
    case 409:
      return restoreTypes["urn:octopushy:backup:not-empty"];
    case 413:
      return "The file is larger than this server accepts.";
    case 429:
      return "Too many restore attempts from this address. Wait 15 minutes and try again.";
    default:
      return errorMessage(error);
  }
}
