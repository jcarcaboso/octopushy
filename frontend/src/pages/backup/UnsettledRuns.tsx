import { Link } from "react-router";
import type { components } from "../../api/schema";
import { statusStyle } from "../../components/status";
import { operationLabel } from "../../lib/format";

export type UnsettledRun = components["schemas"]["UnsettledRun"];

/** Runs not settled when a backup is taken or was taken: none of them is in it. */
export function UnsettledRuns({ runs, links = true }: { runs: UnsettledRun[]; links?: boolean }) {
  return (
    <ul className="stack stack--tiny">
      {runs.map((run) => (
        <li key={run.id}>
          {links ? <Link to={`/runs/${run.id}`}>Run #{run.number}</Link> : <>Run #{run.number}</>}
          {" · "}
          {operationLabel(run.operation)}
          {run.resource ? <> of <span className="mono">{run.resource}</span></> : null}
          {" · "}
          {statusStyle(run.status).label}
        </li>
      ))}
    </ul>
  );
}
