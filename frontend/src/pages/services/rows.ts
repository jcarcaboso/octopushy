import type { GuestSummary, RunSummary, ServiceSummary, UptimeCheck } from "../../api/types";
import { statusStyle, type StateTone } from "../../components/status";
import { nodeOffline } from "../../lib/downNow";
import { busyStatuses, opensInBrowser, percentOf, problemStatuses, waitingStatus, type NodeEntry, type ServiceEntry } from "../../lib/inventory";
import { changesText, runTitle } from "../../lib/runs";
import { groupLinks } from "../../lib/services";

/** One row of the Services list: a service with where it runs and what its state and cause are. */
export interface ServiceRow {
  id: string;
  service: ServiceSummary;
  entry: ServiceEntry;
  machine: GuestSummary;
  node: NodeEntry;
  /** A status for StateMark: the deploy's when it needs something, else what the checks say. */
  state: string;
  /** Another word than the status's own, such as "Partly down". */
  stateLabel?: string;
  /** Not fine and not busy: what the Needs attention filter keeps. */
  attention: boolean;
  /** Why it is not fine, in words; null when it is fine. */
  cause: string | null;
  /** The run behind the state, when a run decided it. */
  run: RunSummary | null;
  /** The check that is down, when one decided it. */
  check: UptimeCheck | null;
  /** The first link, and whether a browser can open it (a tcp:// link cannot). */
  link: string | null;
  opens: boolean;
  /** The first link's host, for the Link column. */
  host: string | null;
  /** Its domain or configured group, by the first link; "No link" without one. */
  domain: string;
  /** How long the first link took to answer, while it is up. */
  latency: number | null;
  /** The lowest 30-day uptime of its links. */
  month: number | null;
}

const busy = busyStatuses;
const tones: Record<StateTone, number> = { fail: 0, caution: 1, wait: 2, live: 3, idle: 4, ok: 5 };

/** Worst first: failed, then caution, waiting, busy, idle, fine. */
export const stateRank = (state: string) => tones[statusStyle(state).state];

export const hostOf = (link: string) => (URL.canParse(link) ? new URL(link).host : link);

/** A run's state in words: "Provision #12 failed: …", "Pipeline #47 waits for you: …". Machines say theirs the same way. */
export function runCause(run: RunSummary | null, status: string, detail: string | null): string | null {
  if (!run) return detail;
  const name = `${runTitle(run)} #${run.number}`;
  if (status === waitingStatus) {
    const changes = changesText(run.changes);
    return changes ? `${name} waits for you: ${changes}` : `${name} waits for you`;
  }
  const verb = status === "failed" ? "failed" : status === "blocked" ? "is blocked" : status === "uncertain" ? "is uncertain" : status;
  const why = run.detail ?? detail;
  return why ? `${name} ${verb}: ${why}` : `${name} ${verb}`;
}

/** The row's state, cause and run, from the deploy status, the node and the checks, in that order. */
export function stateOf(service: ServiceSummary, entry: ServiceEntry, node: NodeEntry): Pick<ServiceRow, "state" | "stateLabel" | "attention" | "cause" | "run" | "check"> {
  const runOf = (status: string) => [service.activeRun, service.lastRun].find((r) => r?.status === status) ?? null;
  if (nodeOffline(node)) {
    return { state: "node-offline", attention: true, cause: `${node.host.name} is offline`, run: null, check: null };
  }
  if (busy.includes(service.status)) {
    const run = service.activeRun;
    return { state: "running", attention: false, cause: run ? `${runTitle(run)} #${run.number} is running` : service.statusDetail, run, check: null };
  }
  if (service.status === waitingStatus) {
    const run = runOf(waitingStatus);
    return { state: waitingStatus, attention: true, cause: runCause(run, waitingStatus, service.statusDetail), run, check: null };
  }
  if (problemStatuses.includes(service.status)) {
    const run = runOf(service.status);
    const cause = service.status === "missing" ? (service.statusDetail ?? "Its folder was deleted") : runCause(run, service.status, service.statusDetail);
    return { state: service.status, attention: true, cause, run, check: null };
  }
  const answered = entry.checks.filter((c) => c.status !== "pending");
  const down = answered.filter((c) => c.status === "down");
  if (down.length > 0) {
    const first = down[0];
    const said = `${hostOf(first.url)} does not answer${first.detail ? `: ${first.detail}` : ""}`;
    if (down.length === answered.length) return { state: "down", attention: true, cause: said, run: null, check: first };
    return { state: "down", stateLabel: "Partly down", attention: true, cause: `${down.length} of ${answered.length} links down. ${said}`, run: null, check: first };
  }
  if (service.status === "pending") return { state: "pending", attention: false, cause: null, run: null, check: null };
  return { state: answered.length > 0 ? "up" : service.status, attention: false, cause: null, run: null, check: null };
}

/** Every service that is not retired or detached, with its machine and node, from the inventory tree. */
export function serviceRows(nodes: NodeEntry[]): ServiceRow[] {
  const domains = new Map<string, string>();
  for (const group of groupLinks(nodes)) {
    for (const link of group.links) {
      if (link.url === link.service.links[0] && !domains.has(link.service.id)) domains.set(link.service.id, group.label ?? "No domain");
    }
  }
  const rows: ServiceRow[] = [];
  for (const node of nodes) {
    for (const machine of node.machines) {
      for (const entry of machine.services) {
        const { service } = entry;
        if (service.status === "retired" || service.status === "detached") continue;
        const link = service.links[0] ?? null;
        const first = link ? (entry.checks.find((c) => c.url === link) ?? null) : null;
        rows.push({
          id: service.id,
          service,
          entry,
          machine: machine.guest,
          node,
          ...stateOf(service, entry, node),
          link,
          opens: link !== null && opensInBrowser(link),
          host: link ? hostOf(link) : null,
          domain: domains.get(service.id) ?? "No link",
          latency: first?.status === "up" ? first.elapsedMs : null,
          month: percentOf(entry.checks, "month"),
        });
      }
    }
  }
  return rows;
}

/** Services Simple tucks away: fine and without a link. Counts still include them. */
export const tucked = (row: ServiceRow) => row.link === null && !row.attention && row.state !== "running";

/** The state a panel or page shows: the row's, else the deploy status when the list has no row (retired, detached). */
export const shownState = (row: ServiceRow | null, service: ServiceSummary) => ({ status: row?.state ?? service.status, label: row?.stateLabel });
