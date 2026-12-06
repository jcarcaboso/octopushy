import { useService, useUptime } from "../../api/queries";
import type { ServiceDetail, ServiceSummary, UptimeCheck } from "../../api/types";
import { isServiceCheck } from "../../lib/inventory";
import type { ServiceRow } from "./rows";

/** A service as its panel and its page show it. `row` is its list row when the inventory has it. */
export interface ServiceModel {
  id: string;
  service: ServiceSummary;
  row: ServiceRow | null;
  detail: ServiceDetail | undefined;
  detailError: unknown;
  checks: UptimeCheck[];
}

/** What a service's panel and page need beyond its row: its detail (definition, runs, policy) and its checks. */
export function useServiceModel(id: string, row: ServiceRow | null) {
  const query = useService(id);
  const uptime = useUptime();
  const service = query.data?.service ?? row?.service;
  const checks = row?.entry.checks ?? uptime.data?.checks.filter((c) => isServiceCheck(c) && c.resource === service?.address) ?? [];
  const model: ServiceModel | null = service ? { id, service, row, detail: query.data, detailError: query.error, checks } : null;
  return { model, isPending: query.isPending && !service, error: query.error };
}
