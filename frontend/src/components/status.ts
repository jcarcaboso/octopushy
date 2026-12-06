import { humanize } from "../lib/format";

/** The old pages' tones, used by Badge and StatusBadge. */
export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "attention" | "uncertain" | "muted";

export type StatusIcon =
  | "check"
  | "clock"
  | "spinner"
  | "hand"
  | "ban"
  | "x"
  | "question"
  | "alert"
  | "missing"
  | "archive"
  | "minus"
  | "dot";

/** Deck's fixed set of state tones; each is a custom property of the theme (`--ok`, `--wait`, ...). */
export type StateTone = "ok" | "wait" | "caution" | "fail" | "live" | "idle";

/** Deck's icon for each state, by lucide name; StateMark draws it. */
export type StateIcon =
  | "circle-check"
  | "loader-circle"
  | "hand"
  | "clock"
  | "circle"
  | "ban"
  | "circle-question-mark"
  | "triangle-alert"
  | "circle-x"
  | "unplug"
  | "circle-minus"
  | "minus"
  | "archive"
  | "circle-pause";

export interface StatusStyle {
  /** The old pages' label. */
  label: string;
  tone: Tone;
  icon: StatusIcon;
  /** Deck's one word for the state, what StateMark shows. */
  word: string;
  state: StateTone;
  mark: StateIcon;
}

const s = (label: string, tone: Tone, icon: StatusIcon, state: StateTone, mark: StateIcon, word = label): StatusStyle => ({
  label,
  tone,
  icon,
  word,
  state,
  mark,
});

/**
 * Every status the app shows, with one label, tone and icon each for the old pages and Deck's word, tone and icon for
 * the new ones, so the same state always looks the same. Deck has one word per state: Failed for a failed run or
 * deploy, Down for a link that does not answer, Offline for a node.
 */
const statuses: Record<string, StatusStyle> = {
  "in-sync": s("In sync", "success", "check", "ok", "circle-check"),
  succeeded: s("Succeeded", "success", "check", "ok", "circle-check"),
  pending: s("Pending", "neutral", "clock", "idle", "clock"),
  queued: s("Queued", "neutral", "clock", "idle", "clock"),
  waiting: s("Waiting", "neutral", "clock", "idle", "clock"),
  assigned: s("Assigned", "info", "spinner", "live", "loader-circle"),
  running: s("Running", "info", "spinner", "live", "loader-circle"),
  "awaiting-approval": s("Awaiting approval", "attention", "hand", "wait", "hand", "Waiting for you"),
  blocked: s("Blocked", "warning", "ban", "caution", "ban"),
  failed: s("Failed", "danger", "x", "fail", "circle-x"),
  uncertain: s("Uncertain", "uncertain", "question", "caution", "circle-question-mark"),
  invalid: s("Invalid", "danger", "alert", "fail", "triangle-alert"),
  missing: s("Missing", "warning", "missing", "caution", "triangle-alert"),
  retired: s("Retired", "muted", "archive", "idle", "archive"),
  detached: s("Detached", "muted", "archive", "idle", "archive"),
  cancelled: s("Cancelled", "muted", "minus", "idle", "circle-minus"),
  skipped: s("Skipped", "muted", "minus", "idle", "minus"),
  // A change from the UI, from its commit to the end of its runs.
  committing: s("Committing", "info", "spinner", "live", "loader-circle"),
  committed: s("Committed", "info", "clock", "idle", "clock"),
  synced: s("Synced", "info", "clock", "idle", "clock"),
  planning: s("Planning", "info", "spinner", "live", "loader-circle"),
  "waiting-for-approval": s("Waiting for approval", "attention", "hand", "wait", "hand", "Waiting for you"),
  applying: s("Applying", "info", "spinner", "live", "loader-circle"),
  applied: s("Applied", "success", "check", "ok", "circle-check"),
  refused: s("Refused", "danger", "ban", "fail", "ban"),
  "no-change": s("No change", "muted", "minus", "idle", "minus"),
  superseded: s("Superseded", "muted", "archive", "idle", "archive"),
  unknown: s("Not on the branch", "uncertain", "question", "caution", "circle-question-mark"),
  dismissed: s("Dismissed", "muted", "minus", "idle", "circle-minus"),
  // Deck's states for links, nodes, agents, keys and versions, computed by the pages that show them.
  up: s("Up", "success", "check", "ok", "circle-check"),
  down: s("Down", "danger", "x", "fail", "circle-x"),
  slow: s("Slow", "warning", "alert", "caution", "triangle-alert"),
  degraded: s("Degraded", "warning", "alert", "caution", "triangle-alert"),
  connected: s("Connected", "success", "check", "ok", "circle-check"),
  offline: s("Offline", "danger", "x", "fail", "unplug"),
  "node-offline": s("Node offline", "danger", "x", "fail", "unplug"),
  active: s("Active", "success", "check", "ok", "circle-check"),
  candidate: s("Candidate", "attention", "clock", "wait", "clock"),
  "not-set": s("Not set", "warning", "missing", "caution", "triangle-alert"),
  rejected: s("Rejected", "muted", "minus", "idle", "circle-minus"),
  revoked: s("Revoked", "muted", "minus", "idle", "circle-minus"),
  unmanaged: s("Unmanaged", "muted", "minus", "idle", "circle-minus"),
  stopped: s("Stopped", "muted", "minus", "idle", "circle-pause"),
  unchecked: s("Not checked", "muted", "minus", "idle", "minus"),
  // No connected agent answers uptime checks, so nothing in the lab is being checked.
  "not-checking": s("Not checked", "warning", "alert", "caution", "triangle-alert"),
  // A machine Proxmox no longer lists at its VMID, or lists on another node than its definition says.
  gone: s("Gone", "danger", "x", "fail", "circle-x"),
  moved: s("Moved", "warning", "alert", "caution", "triangle-alert"),
};

export function statusStyle(status: string): StatusStyle {
  return statuses[status] ?? s(humanize(status), "neutral", "dot", "idle", "circle");
}

export const guestStatuses = [
  "in-sync",
  "pending",
  "queued",
  "running",
  "awaiting-approval",
  "blocked",
  "failed",
  "uncertain",
  "invalid",
  "missing",
  "retired",
  "detached",
] as const;

export const runStatuses = [
  "queued",
  "running",
  "awaiting-approval",
  "blocked",
  "succeeded",
  "failed",
  "uncertain",
  "cancelled",
] as const;
