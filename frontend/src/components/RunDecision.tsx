import { Link } from "react-router";
import { useApproveStep, useCancelRun, useForceStopRun, useRejectStep } from "../api/queries";
import type { RunSummary } from "../api/types";
import { runProgress, runTarget, runTitle } from "../lib/runs";
import { paths } from "../lib/paths";
import { decisionCopy, forceStopCaveat, type RunDecisionKind } from "../lib/runDecisions";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * The confirmation for one decision on a run, with the same words as the Runs page: Approve and Reject a waiting run,
 * Cancel one in progress, Force stop one applying. Keep as is has the focus. Closes itself when the server agrees.
 */
export function RunDecisionDialog({ kind, run, onClose }: { kind: RunDecisionKind; run: RunSummary; onClose: () => void }) {
  const approve = useApproveStep();
  const reject = useRejectStep();
  const cancel = useCancelRun();
  const stop = useForceStopRun();
  const mutation = { approve, reject, cancel, stop }[kind];
  const progress = runProgress(run);
  const step = progress.approval;
  const copy = decisionCopy[kind];
  const close = () => {
    mutation.reset();
    onClose();
  };
  const confirm = () => {
    const done = { onSuccess: () => onClose() };
    if (kind === "cancel") cancel.mutate(run.id, done);
    else if (kind === "stop") stop.mutate(run.id, done);
    else if (step) (kind === "approve" ? approve : reject).mutate({ runId: run.id, stepId: step.id, planSha256: step.planSha256, note: null }, done);
  };
  // Approving takes the fingerprint the operator saw; without one the run cannot be approved.
  const blocked = (kind === "approve" || kind === "reject") && !step ? "This run no longer waits for a decision." : kind === "approve" && !step?.planSha256 ? "The approval fingerprint is missing. Plan again." : null;

  return (
    <ConfirmDialog
      open
      title={`${copy.verb} run #${run.number}?`}
      confirmLabel={copy.confirm}
      danger={kind !== "approve"}
      pending={mutation.isPending}
      disabled={blocked !== null}
      error={mutation.error}
      onClose={close}
      onConfirm={confirm}
    >
      <p className="break">
        <strong>
          {runTitle(run)} {runTarget(run).name}
        </strong>
        {(kind === "approve" || kind === "reject") && progress.note ? <>: {progress.note}</> : null}
      </p>
      <p>{copy.body}</p>
      {kind === "stop" ? <p>{forceStopCaveat}</p> : null}
      {blocked ? <p className="muted">{blocked}</p> : null}
      {kind === "approve" ? (
        <p>
          <Link to={paths.run(run.id)} onClick={close}>
            Open the run
          </Link>{" "}
          to read it in full first.
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
