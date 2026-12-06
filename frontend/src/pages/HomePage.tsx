import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo, useState, type CSSProperties, type FocusEvent } from "react";
import { Link } from "react-router";
import { useVariables } from "../api/queries";
import { StateMark } from "../components/StateMark";
import { ErrorMessage, PageSkeleton } from "../components/States";
import { DownList } from "../components/topbar/DownControl";
import { WaitingList } from "../components/topbar/RunControls";
import { credentialsByUser } from "../lib/credentials";
import { homeSections, useDownNow, useWaitingRuns } from "../lib/labNow";
import { paths } from "../lib/paths";
import { LabMap } from "./home/LabMap";
import { Launcher } from "./home/Launcher";
import { useLabView, type LabView } from "./home/model";
import { NodeCard } from "./home/NodeParts";
import { serviceRows } from "./services/rows";

/** How many rows Waiting and Down show before "N more", so a bad day still leaves the top of the lab above the fold. */
const folds = { waiting: 3, down: 5 } as const;

/** The first `size` items until the operator unfolds the rest, with the line that does it, or `unfold`. */
function useFold<T>(items: T[], size: number, noun: string) {
  const [open, setOpen] = useState(false);
  const hidden = open ? 0 : Math.max(0, items.length - size);
  const more =
    hidden > 0 ? (
      <button type="button" className="morelink hsec__more" onClick={() => setOpen(true)}>
        {hidden} more {noun}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
    ) : null;
  return { shown: hidden > 0 ? items.slice(0, size) : items, more, unfold: () => setOpen(true) };
}

const views: [LabView, string][] = [
  ["services", "Services"],
  ["map", "Map"],
];

/**
 * Home: what waits for the operator, what is down now, then the lab, as the node strip and the launcher or as a map.
 * On a calm day the first two give way to one line, so the lab is what you see.
 */
export function HomePage() {
  const down = useDownNow();
  const waiting = useWaitingRuns();
  const variables = useVariables();
  const [view, setView] = useLabView();
  const rows = useMemo(() => serviceRows(down.nodes), [down.nodes]);
  const keys = useMemo(() => credentialsByUser(variables.data), [variables.data]);
  const waitFold = useFold(waiting.runs, folds.waiting, "waiting");
  const downFold = useFold(down.rows, folds.down, "down");

  if (!down.ready && !down.error) return <PageSkeleton rows={4} />;
  if (!down.ready) return <ErrorMessage error={down.error} title="The lab could not be loaded" />;

  const n = down.nodes.length;
  // The top bar's Waiting and Down focus these sections instead of opening a popover: shown whole, then.
  const unfoldOnFocus = (unfold: () => void) => (event: FocusEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) unfold();
  };

  return (
    <div className="home">
      <h1 className="visually-hidden">Home</h1>
      {waiting.runs.length > 0 ? (
        <section
          className="hwait"
          id={homeSections.waiting}
          tabIndex={-1}
          aria-labelledby="home-waiting-n home-waiting-t"
          onFocus={unfoldOnFocus(waitFold.unfold)}
        >
          <div className="hwait__head">
            <span className="hwait__n" id="home-waiting-n">
              {waiting.runs.length}
            </span>
            <h2 className="hwait__t" id="home-waiting-t">
              waiting for you
            </h2>
          </div>
          <div className="hwait__rows">
            <WaitingList runs={waitFold.shown} />
            {waitFold.more}
          </div>
        </section>
      ) : null}
      {down.rows.length > 0 ? (
        <section className="hsec hsec--down" id={homeSections.down} tabIndex={-1} aria-labelledby="home-down-t" onFocus={unfoldOnFocus(downFold.unfold)}>
          <div className="hsec__head">
            <h2 id="home-down-t">Down now</h2>
            <span className="hsec__n">{down.rows.length}</span>
            <Link className="hsec__end" to={paths.events}>
              History
              <ChevronRight size={14} aria-hidden="true" />
            </Link>
          </div>
          <DownList rows={downFold.shown} />
          {downFold.more}
        </section>
      ) : (
        // Also under runs that wait: the top bar's All up then has its line to go to.
        <p className="calmline" id={homeSections.down} tabIndex={-1}>
          <StateMark status="up" label="Everything is up" />
        </p>
      )}
      <section className="hsec hsec--lab" aria-labelledby="home-lab-t">
        <div className="hsec__head">
          <h2 id="home-lab-t">Lab</h2>
          <div className="seg seg--s hsec__end" role="group" aria-label="Show the lab as">
            {views.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {n === 0 ? (
          <p className="hsec__empty">No nodes yet. A node is an installation in the lab repository.</p>
        ) : view === "map" ? (
          <LabMap nodes={down.nodes} rows={rows} />
        ) : (
          <>
            <ul className="hnodes" aria-label="Nodes" style={{ "--n": n <= 4 ? n : Math.ceil(n / 2) } as CSSProperties}>
              {down.nodes.map((node) => (
                <NodeCard key={node.key} node={node} />
              ))}
            </ul>
            <Launcher rows={rows} keys={keys} />
          </>
        )}
      </section>
    </div>
  );
}
