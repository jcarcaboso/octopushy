import { Check, ChevronRight, Hand, LoaderCircle, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useRun } from "../../api/queries";
import type { RunSummary } from "../../api/types";
import { homeSections, useRunningRuns, useWaitingRuns } from "../../lib/labNow";
import { paths } from "../../lib/paths";
import { runProgress, runTarget, runTitle } from "../../lib/runs";
import { KindTile } from "../KindTile";
import { statusStyle } from "../status";
import type { RunDecisionKind } from "../../lib/runDecisions";
import { RunDecisionDialog } from "../RunDecision";
import { Detached, Popover } from "./Popover";
import { triggerProps, usePopover } from "./popoverState";

type Deciding = { kind: RunDecisionKind; run: RunSummary } | null;

const focusLost = () => !document.activeElement || document.activeElement === document.body;

/**
 * Keeps the focus in a list of runs when the row holding it goes, as after an approval or a cancel: on the popover (or
 * Home's section) the list sits in, whose heading then reads first. A confirmation opened from a row counts as inside.
 * Returns the list's ref, and `settle` for the confirmation's close, when the row may already be gone.
 */
function useKeepFocus(runs: RunSummary[]) {
  const list = useRef<HTMLUListElement>(null);
  const inside = useRef(false);
  const restore = useCallback(() => {
    if (!inside.current || !focusLost()) return;
    inside.current = false;
    list.current?.closest<HTMLElement>("[tabindex='-1']")?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const track = (event: FocusEvent) => {
      const target = event.target as Element;
      if (target.closest("dialog")) return;
      inside.current = Boolean(list.current?.contains(target));
    };
    document.addEventListener("focusin", track);
    return () => document.removeEventListener("focusin", track);
  }, []);
  useLayoutEffect(restore, [runs, restore]);
  return { list, settle: () => requestAnimationFrame(restore) };
}

/** When the last run leaves and its popover with it, the focus goes to the page rather than nowhere. */
function useFocusPageWhenEmpty(count: number, open: boolean) {
  useLayoutEffect(() => {
    if (count === 0 && open && focusLost()) document.getElementById("main")?.focus({ preventScroll: true });
  }, [count, open]);
}

/** Where the run works, and what it says: "mrb-crt-01 · vaultwarden/server 1.32.7 to 1.33.2". */
function runLine(run: RunSummary, lead?: string | null) {
  const target = runTarget(run);
  return [lead, target.host ?? target.node, runProgress(run).note].filter(Boolean).join(" · ");
}

/**
 * The runs that wait for approval, with Review, Reject and Approve in that order, each Reject and Approve confirming in
 * a dialog that says what happens. The yellow block on Home shows the same rows.
 */
export function WaitingList({ runs }: { runs: RunSummary[] }) {
  const [deciding, setDeciding] = useState<Deciding>(null);
  const { list, settle } = useKeepFocus(runs);
  return (
    <>
      <ul ref={list} className="wlist" aria-label="Waiting for you">
        {runs.map((run) => {
          const step = runProgress(run).approval;
          const name = `${runTitle(run)} ${runTarget(run).name}`;
          return (
            <li key={run.id} className="wlist__row">
              <Link className="wlist__main" to={paths.run(run.id)}>
                <span className="wlist__title">{name}</span>
                <span className="wlist__sub">{runLine(run)}</span>
              </Link>
              <div className="wlist__actions">
                <Link className="button button--small wbtn" to={paths.run(run.id)} aria-label={`Review ${name}`}>
                  Review
                </Link>
                <button type="button" className="button button--small wbtn" onClick={() => setDeciding({ kind: "reject", run })} disabled={!step} aria-label={`Reject ${name}`}>
                  <X size={15} aria-hidden="true" />
                  Reject
                </button>
                <button
                  type="button"
                  className="button button--small wbtn wbtn--ink"
                  onClick={() => setDeciding({ kind: "approve", run })}
                  disabled={!step?.planSha256}
                  title={step && !step.planSha256 ? "The approval fingerprint is missing. Plan again." : undefined}
                  aria-label={`Approve ${name}`}
                >
                  <Check size={15} aria-hidden="true" />
                  Approve
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {deciding ? (
        <Detached>
          <RunDecisionDialog
            kind={deciding.kind}
            run={deciding.run}
            onClose={() => {
              setDeciding(null);
              settle();
            }}
          />
        </Detached>
      ) : null}
    </>
  );
}

/** Waiting N, in yellow; absent when nothing waits. */
export function WaitingControl() {
  const { runs } = useWaitingRuns();
  const pop = usePopover();
  useFocusPageWhenEmpty(runs.length, pop.open);
  if (runs.length === 0) return null;
  return (
    <div className="gctl">
      <button type="button" className="pill pill--wait" {...triggerProps(pop, homeSections.waiting)} aria-label={`Waiting for you: ${runs.length}`}>
        <Hand size={16} aria-hidden="true" />
        <span className="pill__w">Waiting</span>
        <b>{runs.length}</b>
      </button>
      <Popover pop={pop} label="Waiting for you" className="pop--waiting">
        <div className="pop__head">
          <Hand size={18} aria-hidden="true" />
          <h2>Waiting for you</h2>
          <span className="pop__n">{runs.length}</span>
        </div>
        <WaitingList runs={runs} />
      </Popover>
    </div>
  );
}

/** Cancel where the run can be cancelled, Force stop where its agent can stop it: what the run page offers. */
function RunningActions({ run, onDecide }: { run: RunSummary; onDecide: (kind: RunDecisionKind) => void }) {
  // Only the run's detail says whether it can be force stopped.
  const { data } = useRun(run.id);
  const name = `${runTitle(run)} ${runTarget(run).name}`;
  return (
    <div className="prow__actions">
      {run.canCancel ? (
        <button type="button" className="button button--small" onClick={() => onDecide("cancel")} aria-label={`Cancel ${name}`}>
          Cancel
        </button>
      ) : null}
      {data?.canForceStop ? (
        <button type="button" className="button button--small prow__stop" onClick={() => onDecide("stop")} aria-label={`Force stop ${name}`}>
          Force stop
        </button>
      ) : null}
    </div>
  );
}

/**
 * A run in progress, under a heading that already says Running: its step, where it works and what it waits for, never
 * "Running" again. "Apply · pve01 · Waiting for an agent with the labels [home]".
 */
function runningLine(run: RunSummary) {
  const target = runTarget(run);
  const { label } = runProgress(run);
  const step = run.status === "queued" ? "Queued" : label === statusStyle(run.status).label ? null : label;
  return [step, target.host ?? target.node, run.waiting ?? run.detail].filter(Boolean).join(" · ");
}

const runKind = (run: RunSummary) => (run.resourceKind === "service" ? "service" : run.resourceKind === "installation" ? "node" : "machine");

/** The runs in progress: what each does and at which step, each opening its run. */
export function RunningList({ runs }: { runs: RunSummary[] }) {
  const [deciding, setDeciding] = useState<Deciding>(null);
  const { list, settle } = useKeepFocus(runs);
  return (
    <>
      <ul ref={list} className="plist" aria-label="Running">
        {runs.map((run) => (
          <li key={run.id} className="prow">
            <KindTile kind={runKind(run)} />
            <Link className="prow__main" to={paths.run(run.id)}>
              <span className="prow__title">
                {runTitle(run)} {runTarget(run).name}
              </span>
              <span className="prow__sub">{runningLine(run)}</span>
            </Link>
            <RunningActions run={run} onDecide={(kind) => setDeciding({ kind, run })} />
          </li>
        ))}
      </ul>
      {deciding ? (
        <Detached>
          <RunDecisionDialog
            kind={deciding.kind}
            run={deciding.run}
            onClose={() => {
              setDeciding(null);
              settle();
            }}
          />
        </Detached>
      ) : null}
    </>
  );
}

/** Running N: absent when nothing runs. */
export function RunningControl() {
  const { runs } = useRunningRuns();
  const pop = usePopover();
  useFocusPageWhenEmpty(runs.length, pop.open);
  if (runs.length === 0) return null;
  return (
    <div className="gctl">
      <button type="button" className="pill pill--run" {...triggerProps(pop)} aria-label={`Running: ${runs.length}`}>
        <LoaderCircle size={16} className="spin" aria-hidden="true" />
        <span className="pill__w">Running</span>
        <b>{runs.length}</b>
      </button>
      <Popover pop={pop} label="Running" className="pop--running">
        <div className="pop__head">
          <h2>Running</h2>
          <span className="pop__n">{runs.length}</span>
          <Link className="pop__link" to={paths.runs}>
            Runs
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
        </div>
        <RunningList runs={runs} />
      </Popover>
    </div>
  );
}
