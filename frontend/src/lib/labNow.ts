import { useMemo } from "react";
import { useAgents, useInventory, useRepository, useRuns, useUptime, useVariables } from "../api/queries";
import type { RunSummary } from "../api/types";
import { downNow, type DownRow } from "./downNow";
import { buildTree, type NodeEntry } from "./inventory";

/**
 * What the top bar and Home both show, from the same queries, so they give the same answers: the Down now queue, the
 * runs waiting for approval and the runs in progress.
 */

/** Home's sections for Waiting and Down: on Home the top bar scrolls to them instead of opening a popover over the same rows. */
export const homeSections = { waiting: "home-waiting", down: "home-down" } as const;

export interface DownNow {
  rows: DownRow[];
  /** The tree the rows come from, for anything that needs the rest (the command bar). */
  nodes: NodeEntry[];
  /** False until the inventory and the checks have answered: until then nothing can be said to be up. */
  ready: boolean;
  /** The inventory could not be read, so whether anything is down is not known. */
  error: unknown;
}

const noNodes: NodeEntry[] = [];

/** The Down now queue (lib/downNow), from the inventory, the uptime checks, the agents, the keys nobody set and the repository. */
export function useDownNow(): DownNow {
  const inventory = useInventory();
  const uptime = useUptime();
  const agents = useAgents();
  const variables = useVariables();
  const repository = useRepository();
  const nodes = useMemo(() => (inventory.data ? buildTree(inventory.data, uptime.data) : noNodes), [inventory.data, uptime.data]);
  const rows = useMemo(
    () => downNow({ nodes, checking: uptime.data?.checking ?? true, agents: agents.data, missing: variables.data?.missing, repository: repository.data }),
    [nodes, uptime.data, agents.data, variables.data, repository.data],
  );
  return {
    rows,
    nodes,
    // A failed uptime read still lets the statuses speak; a pending one is waited for.
    ready: Boolean(inventory.data) && !uptime.isPending,
    error: inventory.data ? null : inventory.error,
  };
}

export interface RunList {
  runs: RunSummary[];
  ready: boolean;
}

const noRuns: RunSummary[] = [];

/** Runs waiting for the operator's approval, newest first. */
export function useWaitingRuns(): RunList {
  const waiting = useRuns("awaiting-approval");
  return { runs: waiting.data ?? noRuns, ready: Boolean(waiting.data) };
}

/** Runs in progress: running, then queued for an agent; each newest first. */
export function useRunningRuns(): RunList {
  const running = useRuns("running");
  const queued = useRuns("queued");
  const runs = useMemo(() => [...(running.data ?? noRuns), ...(queued.data ?? noRuns)], [running.data, queued.data]);
  return { runs, ready: Boolean(running.data && queued.data) };
}
