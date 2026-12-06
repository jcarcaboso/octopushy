import { Ban, ChevronRight, CircleX, OctagonX, RotateCcw, SquareTerminal } from "lucide-react";
import { useMemo, useState } from "react";
import { isNotFound } from "../api/client";
import { Link, useNavigate, useParams } from "react-router";
import { isRunFinished, useCancelRun, useCloseRun, useForceStopRun, useRun, useRunAgain } from "../api/queries";
import type { RunDetail } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { decisionCopy, forceStopCaveat } from "../lib/runDecisions";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { ErrorMessage, NotFound, PageSkeleton } from "../components/States";
import { buildRunOverview } from "../lib/changes";
import { humanize, operationLabel, reasonLabel, runResourcePath } from "../lib/format";
import { paths } from "../lib/paths";
import { RunChanges } from "./run/RunChanges";
import { RunFiles } from "./run/RunFiles";
import { RunFoot } from "./run/RunFoot";
import { RunTasks } from "./run/RunTasks";
import { RunVerdict } from "./run/RunVerdict";
import { onBlock } from "./run/steps";
import { RunPlaces, RunTile } from "./run/subject";
import { lastSegment } from "./run/steps";
import { StepList } from "./run/StepList";

const closeExplanation =
  "Closing records the run as failed after you have looked at it. Nothing is changed on Proxmox; the next plan shows the real state.";

function UncertainNotice() {
  return (
    <div className="verdict__notice">
      <p className="verdict__cause">The outcome is uncertain</p>
      <p>
        An agent stopped reporting while a step ran, so Octopushy cannot tell whether the change was made. Nothing is
        retried automatically. If the agent comes back, its result is still recorded here.
      </p>
      <p>
        Otherwise check the infrastructure, then close the run and plan again. {closeExplanation}
      </p>
    </div>
  );
}

/** The panel of what the run is about, on its list page. */
function subjectPeek(run: RunDetail["run"]): string | null {
  switch (run.resourceKind) {
    case "service":
      return paths.servicePeek(run.resourceId);
    case "guest":
      return paths.machinePeek(run.resourceId);
    case "installation":
      return paths.nodePeek(run.resourceId);
    default:
      return null;
  }
}

export function RunPage() {
  const { id = "" } = useParams();
  const { data, error, isPending } = useRun(id);
  const cancel = useCancelRun();
  const close = useCloseRun();
  const forceStop = useForceStopRun();
  const again = useRunAgain();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<"cancel" | "stop" | "close" | "again" | null>(null);
  const steps = data?.steps;
  const tiles = useMemo(() => (steps ? buildRunOverview(steps) : []), [steps]);
  useDocumentTitle(data ? `Run #${data.run.number}` : undefined);

  if (isPending) return <PageSkeleton rows={3} />;
  if (!data) return isNotFound(error) ? <NotFound what="run" /> : <ErrorMessage error={error} title="The run could not be loaded" />;

  const run = data.run;
  const number = run.number;
  const live = !isRunFinished(run.status);
  const name = lastSegment(run.address);
  // A configure run runs one action of its workflow, which says more than "Configure".
  const preview = run.operation === "configure" ? (data.steps.find((s) => s.configurePreview)?.configurePreview ?? null) : null;
  const solid = onBlock(run.status);
  // On a coloured block the first way forward is the dark button and the rest are a deeper step of the colour.
  const lead = solid ? "button button--ink" : "button";
  const next = solid ? "button button--on-colour" : "button";
  const peek = subjectPeek(run);
  const failed = run.status === "failed" && data.steps.some((s) => s.status === "failed");

  return (
    <div className="rpage">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link to={paths.runs}>Runs</Link>
        <ChevronRight size={14} aria-hidden="true" />
        <span aria-current="page">Run #{number}</span>
      </nav>
      <header className="detail-head rpage__head">
        <RunTile run={run} size="xl" />
        <h1>
          <span>{preview ? humanize(preview.action) : operationLabel(run.operation)}</span> <span>{name}</span>
        </h1>
      </header>
      <div className="detail-sub rpage__sub">
        <RunPlaces run={run} all />
        <span>{reasonLabel(run.reason)}</span>
        {preview ? <span className="mono">{preview.playbook}</span> : null}
        <Link to={runResourcePath(run)} className="mono rpage__address">
          {run.address}
        </Link>
      </div>
      {error ? <ErrorMessage error={error} title="Showing the last data; refreshing failed" /> : null}
      <RunVerdict
        detail={data}
        tiles={tiles}
        live={live}
        notice={run.status === "uncertain" ? <UncertainNotice /> : null}
        actions={
          <>
            {data.canRunAgain ? (
              <button type="button" className={lead} onClick={() => setConfirm("again")}>
                <RotateCcw size={16} aria-hidden="true" />
                Run again
              </button>
            ) : null}
            {data.canClose ? (
              <button type="button" className={data.canRunAgain ? next : lead} onClick={() => setConfirm("close")}>
                <CircleX size={16} aria-hidden="true" />
                Close run
              </button>
            ) : null}
            {data.canCancel ? (
              <button type="button" className={solid ? next : "button"} onClick={() => setConfirm("cancel")}>
                <Ban size={16} aria-hidden="true" />
                Cancel run
              </button>
            ) : null}
            {data.canForceStop ? (
              <button type="button" className={solid ? next : "button button--stop"} onClick={() => setConfirm("stop")}>
                <OctagonX size={16} aria-hidden="true" />
                Force stop
              </button>
            ) : null}
            {failed ? (
              <a className={next} href="#run-steps-title">
                <SquareTerminal size={16} aria-hidden="true" />
                Read the log
              </a>
            ) : null}
            {solid && run.status !== "awaiting-approval" && peek ? (
              <Link className={next} to={peek}>
                Open {name}
              </Link>
            ) : null}
          </>
        }
      />
      <RunChanges detail={data} tiles={tiles} finished={!live} />
      <RunFiles detail={data} finished={!live} />
      <RunTasks detail={data} finished={!live} />
      <section className="run-section" aria-labelledby="run-steps-title">
        <h2 id="run-steps-title" className="run-section__title">{live ? "How it is going" : "How it went"}</h2>
        <StepList detail={data} />
      </section>
      <RunFoot detail={data} />
      <ConfirmDialog
        open={confirm === "cancel"}
        title={`Cancel run #${number}?`}
        confirmLabel={decisionCopy.cancel.confirm}
        danger
        pending={cancel.isPending}
        error={cancel.error}
        onClose={() => {
          setConfirm(null);
          cancel.reset();
        }}
        onConfirm={() => cancel.mutate(run.id, { onSuccess: () => setConfirm(null) })}
      >
        <p>{decisionCopy.cancel.body}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "stop"}
        title={`Force stop run #${number}?`}
        confirmLabel="Force stop the run"
        danger
        pending={forceStop.isPending}
        error={forceStop.error}
        onClose={() => {
          setConfirm(null);
          forceStop.reset();
        }}
        onConfirm={() => forceStop.mutate(run.id, { onSuccess: () => setConfirm(null) })}
      >
        <p>{decisionCopy.stop.body}</p>
        <p>{forceStopCaveat}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "close"}
        title={`Close run #${number}?`}
        confirmLabel="Close the run"
        pending={close.isPending}
        error={close.error}
        onClose={() => {
          setConfirm(null);
          close.reset();
        }}
        onConfirm={() => close.mutate(run.id, { onSuccess: () => setConfirm(null) })}
      >
        <p>{closeExplanation}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "again"}
        title={`Run #${number} again?`}
        confirmLabel="Start a new run"
        pending={again.isPending}
        error={again.error}
        onClose={() => {
          setConfirm(null);
          again.reset();
        }}
        onConfirm={() =>
          again.mutate(run.id, {
            onSuccess: (started) => {
              setConfirm(null);
              navigate(`/runs/${started.runId}`);
            },
          })
        }
      >
        <p>
          A new run of the same work starts from the latest revision. It plans again and asks for approval as its
          policy says. Nothing of this run is reused.
        </p>
      </ConfirmDialog>
    </div>
  );
}
