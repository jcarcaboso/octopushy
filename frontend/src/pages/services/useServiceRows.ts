import { useMemo } from "react";
import { useInventory, useUptime } from "../../api/queries";
import { buildTree } from "../../lib/inventory";
import { serviceRows } from "./rows";

/** Every service as a row of the Services list, from the inventory and the uptime checks. */
export function useServiceRows() {
  const inventory = useInventory();
  const uptime = useUptime();
  const rows = useMemo(() => (inventory.data ? serviceRows(buildTree(inventory.data, uptime.data)) : []), [inventory.data, uptime.data]);
  return { rows, loaded: Boolean(inventory.data), isPending: inventory.isPending, error: inventory.error };
}
