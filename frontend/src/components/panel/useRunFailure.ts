import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { keys } from "../../api/queries";
import type { LogLine, RunSummary } from "../../api/types";

export interface RunFailure {
  /** The step that failed, by name. */
  step: string | null;
  /** What its last attempt reported. */
  error: string | null;
  /** The last lines of that attempt's log. */
  lines: LogLine[];
}

const tail = 6;

/**
 * Why a failed (or blocked, or uncertain) run stopped: its failed step, the error of the step's last attempt and the
 * last lines of that attempt's log. Reads the run, then only the end of the log. Null while it loads or for no run.
 */
export function useRunFailure(run: RunSummary | null | undefined): RunFailure | null {
  const enabled = Boolean(run && ["failed", "blocked", "uncertain"].includes(run.status));
  const id = enabled && run ? run.id : "";
  // The run page's query: a finished run does not change, so it is read once here.
  const detail = useQuery({
    queryKey: keys.run(id),
    queryFn: () => unwrap(api.GET("/api/runs/{id}", { params: { path: { id } } })),
    enabled,
  });
  const steps = enabled ? (detail.data?.steps ?? []) : [];
  const step = steps.findLast((s) => s.status === run?.status) ?? steps.findLast((s) => s.status === "failed") ?? null;
  const attempt = step?.attempts.at(-1) ?? null;
  const log = useQuery({
    queryKey: ["log-tail", attempt?.id ?? ""],
    queryFn: () =>
      unwrap(api.GET("/api/attempts/{id}/log", { params: { path: { id: attempt!.id }, query: { after: Math.max(-1, attempt!.logLines - tail - 2), limit: 50 } } })),
    enabled: Boolean(attempt && attempt.logLines > 0),
    staleTime: Infinity,
  });
  if (!enabled || !detail.data) return null;
  return { step: step?.name ?? null, error: attempt?.error ?? step?.detail ?? null, lines: (log.data?.lines ?? []).slice(-tail) };
}
