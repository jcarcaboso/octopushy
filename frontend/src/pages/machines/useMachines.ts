import { useMemo } from "react";
import { useGuest, useInventory, useUptime } from "../../api/queries";
import type { GuestDetail, GuestSummary, UptimeCheck } from "../../api/types";
import { buildTree, isMachineCheck } from "../../lib/inventory";
import { machineRows, type MachineRow } from "./rows";

/** Every machine as a row of the Machines list, from the inventory and the uptime checks. */
export function useMachineRows() {
  const inventory = useInventory();
  const uptime = useUptime();
  const rows = useMemo(() => (inventory.data ? machineRows(buildTree(inventory.data, uptime.data)) : []), [inventory.data, uptime.data]);
  return { rows, loaded: Boolean(inventory.data), isPending: inventory.isPending, error: inventory.error };
}

/** A machine as its panel and its page show it. `row` is its list row when the inventory has it. */
export interface MachineModel {
  id: string;
  guest: GuestSummary;
  row: MachineRow | null;
  detail: GuestDetail | undefined;
  detailError: unknown;
  /** Its own checks: SSH, or HTTP for an attached machine. */
  checks: UptimeCheck[];
}

/** What a machine's panel and page need beyond its row: its detail (definition, configuration, runs, keys) and its checks. */
export function useMachineModel(id: string, row: MachineRow | null) {
  const query = useGuest(id);
  const uptime = useUptime();
  const guest = query.data?.guest ?? row?.guest ?? undefined;
  const checks = row?.entry?.checks ?? uptime.data?.checks.filter((c) => isMachineCheck(c) && c.resource === guest?.address) ?? [];
  const model: MachineModel | null = guest ? { id, guest, row, detail: query.data, detailError: query.error, checks } : null;
  return { model, isPending: query.isPending && !guest, error: query.error };
}

/** The state a panel or page shows: the row's, else the guest's own status (before the inventory loads, or retired). */
export const shownState = (model: Pick<MachineModel, "row" | "guest">) => ({
  status: model.row?.state ?? model.guest.status,
  label: model.row?.stateLabel,
});
