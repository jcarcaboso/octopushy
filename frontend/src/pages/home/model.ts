import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import { nodeOffline } from "../../lib/downNow";
import type { NodeEntry } from "../../lib/inventory";
import type { ServiceRow } from "../services/rows";

/** Home's lower half: the node strip and the launcher, or the lab as a map. Kept in this browser, and `?lab=` in the address wins. */
export type LabView = "services" | "map";

export const LAB_VIEW_KEY = "octopushy.home.lab";

const isLabView = (value: unknown): value is LabView => value === "services" || value === "map";

function readStored(): LabView {
  try {
    const value = window.localStorage.getItem(LAB_VIEW_KEY);
    return isLabView(value) ? value : "services";
  } catch {
    return "services";
  }
}

export function useLabView(): [LabView, (view: LabView) => void] {
  const [params, setParams] = useSearchParams();
  const [stored, setStored] = useState(readStored);
  const asked = params.get("lab");
  const view = isLabView(asked) ? asked : stored;
  const set = useCallback(
    (next: LabView) => {
      try {
        window.localStorage.setItem(LAB_VIEW_KEY, next);
      } catch {
        // Without storage the choice lasts until the page is left.
      }
      setStored(next);
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          if (next === "map") out.set("lab", "map");
          else out.delete("lab");
          return out;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return [view, set];
}

/** A service that needs nothing: no mark on a tile. A run in progress is shown, though it needs nothing of the operator. */
export const serviceFine = (row: ServiceRow) => !row.attention && row.state !== "running";

/** The word a service tile shows, shorter than the state's own where the tile is narrow. */
export const shortLabel = (row: ServiceRow) => (row.state === "awaiting-approval" ? "Waiting" : row.stateLabel);

/** Since when, as a person says it: "Thursday 18:40" within the week, else "12 Nov". */
export function sinceWhen(value: string | null, now = Date.now()): string | null {
  if (!value) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const week = now - at.getTime() < 6 * 86_400_000;
  return week
    ? at.toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" }).replace(" at ", " ")
    : at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** Domains by name, with "No domain" and "No link" last, as on the Services list. */
export const groupOrder = (a: string, b: string) => {
  const last = (x: string) => (x === "No link" ? 2 : x === "No domain" ? 1 : 0);
  return last(a) - last(b) || a.localeCompare(b);
};

/** The node's state when it is not fine: Offline, or what its checks say. */
export function nodeStatus(node: NodeEntry): string | null {
  if (nodeOffline(node)) return "offline";
  if (node.state.health === "fine") return null;
  // The cause is "down", "degraded" or the deploy status, each a status StateMark knows.
  return node.state.cause ?? "failed";
}
