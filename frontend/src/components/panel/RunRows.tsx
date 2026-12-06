import { ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";
import { Link } from "react-router";
import type { RunSummary } from "../../api/types";
import { reasonLabel } from "../../lib/format";
import { paths } from "../../lib/paths";
import { changesText, foldNothingNew, runTitle } from "../../lib/runs";
import { RelativeTime } from "../RelativeTime";
import { StateMark } from "../StateMark";

function RunRow({ run, folded = false }: { run: RunSummary; folded?: boolean }) {
  const said = run.status === "succeeded" ? changesText(run.changes) : (run.detail ?? changesText(run.changes));
  return (
    <li className={folded ? "prow-folded" : undefined}>
      <Link className="prow prow--run" to={paths.run(run.id)}>
        <StateMark status={run.status} iconOnly />
        <span className="prow__main">
          <span className="prow__title">
            {runTitle(run)} #{run.number}
          </span>
          {said ? <span className="prow__sub">{said}</span> : null}
        </span>
        <span className="prow__end">
          <RelativeTime value={run.finishedAt ?? run.startedAt ?? run.createdAt} />
        </span>
      </Link>
    </li>
  );
}

/**
 * A thing's last runs, compact: state, title and number, what it did or said, when. Each opens its run. Neighbouring
 * runs of the same title and reason that found nothing new fold into one line that opens in place.
 */
export function RunRows({ runs, label }: { runs: readonly RunSummary[]; label: string }) {
  // Groups are known by their oldest run, which stays the same when a newer run joins.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  return (
    <ul className="prows" aria-label={label}>
      {foldNothingNew(runs).map((group) => {
        if (group.length === 1) return <RunRow key={group[0].id} run={group[0]} />;
        const newest = group[0];
        const oldest = group[group.length - 1];
        const open = unfolded.has(oldest.id);
        const toggle = () =>
          setUnfolded((current) => {
            const next = new Set(current);
            if (!next.delete(oldest.id)) next.add(oldest.id);
            return next;
          });
        return (
          <Fragment key={oldest.id}>
            <li>
              <button type="button" className="prow prow--fold" aria-expanded={open} onClick={toggle}>
                <ChevronRight className="prow__chevron" size={16} aria-hidden="true" />
                <span className="prow__main">
                  <span className="prow__title">
                    {group.length} runs of {runTitle(newest)} found nothing new
                  </span>
                  <span className="prow__sub">
                    #{oldest.number} to #{newest.number} · {reasonLabel(newest.reason).toLowerCase()}
                  </span>
                </span>
                <span className="prow__end">
                  <RelativeTime value={newest.finishedAt ?? newest.startedAt ?? newest.createdAt} />
                </span>
              </button>
            </li>
            {open ? group.map((run) => <RunRow key={run.id} run={run} folded />) : null}
          </Fragment>
        );
      })}
    </ul>
  );
}
