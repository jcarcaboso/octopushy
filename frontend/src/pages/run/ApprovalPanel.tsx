import { Check, Hand, X } from "lucide-react";
import { useId, useState } from "react";
import { useApproveStep, useRejectStep } from "../../api/queries";
import type { Step } from "../../api/types";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Hash } from "../../components/Mono";
import { RelativeTime } from "../../components/RelativeTime";
import type { Tile } from "../../lib/changes";
import type { PlanSummary } from "../../lib/plan";
import { decisionCopy } from "../../lib/runDecisions";
import { ChangeOverview } from "./ChangeOverview";
import { PlanCountsLine } from "./PlanChanges";

export interface ApprovalPanelProps {
  runId: string;
  /** The run's number, for the confirmation's title. */
  runNumber: number;
  step: Step;
  plan: PlanSummary | null;
  /** The run's changes as overview tiles, shown while the step waits for a decision. */
  overview?: Tile[];
  /** The run configures a guest, so this names a preview rather than a plan. */
  configure?: boolean;
  /** The run is a service's pipeline, so this names one document covering every stage. */
  pipeline?: boolean;
  /** The run rotates a guest's key: approving does the stage described, and nothing else. */
  rotation?: boolean;
  /** It already sits in the yellow block of what waits, as on the run's page; else it draws its own. */
  inBlock?: boolean;
}

function fingerprintLabel(configure: boolean, pipeline: boolean) {
  return pipeline ? "Pipeline document SHA-256" : configure ? "Preview SHA-256" : "Plan SHA-256";
}

function Decided({ step, configure, pipeline }: { step: Step; configure: boolean; pipeline: boolean }) {
  const approval = step.approval!;
  const byPolicy = approval.decidedBy === "policy";
  const rejected = approval.decision === "rejected";
  return (
    <div className="decision">
      <div>
        {rejected ? (
          <strong>Rejected by {approval.decidedBy}</strong>
        ) : byPolicy ? (
          <strong>Approved by policy</strong>
        ) : (
          <strong>Approved by {approval.decidedBy}</strong>
        )}{" "}
        {approval.decidedAt ? <RelativeTime value={approval.decidedAt} /> : null}
      </div>
      {approval.note ? <p className="decision__note">{approval.note}</p> : null}
      {approval.planSha256 ? (
        <div className="small muted inline-group">
          {fingerprintLabel(configure, pipeline)} <Hash value={approval.planSha256} label="Copy the approval fingerprint" />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The decision on a step that waits: what approving does, the fingerprint it binds to, a note, then Reject and Approve,
 * each confirmed in a dialog that says what happens. Approve sends the fingerprint shown; without one it cannot be given.
 */
export function ApprovalPanel({
  runId, runNumber, step, plan, overview = [], configure = false, pipeline = false, rotation = false, inBlock = false,
}: ApprovalPanelProps) {
  const approve = useApproveStep();
  const reject = useRejectStep();
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState<"approve" | "reject" | null>(null);
  const noteId = useId();
  const approval = step.approval;

  if (approval?.decision) return <Decided step={step} configure={configure} pipeline={pipeline} />;
  if (step.status !== "awaiting-approval") return null;

  const planSha256 = approval?.planSha256 ?? null;
  const pending = approve.isPending || reject.isPending;
  const mutation = asking === "reject" ? reject : approve;
  const close = () => {
    approve.reset();
    reject.reset();
    setAsking(null);
  };
  const decide = () => {
    if (!asking) return;
    const input = { runId, stepId: step.id, planSha256, note: note.trim() || null };
    (asking === "approve" ? approve : reject).mutate(input, { onSuccess: () => setAsking(null) });
  };
  const copy = asking ? decisionCopy[asking] : null;

  const body = (
    <div className="approval">
      <ChangeOverview tiles={overview} />
      <p className="approval__say">
        {step.detail ?? "This guest's policy asks for approval before applying."}{" "}
        {pipeline
          ? "Approving covers every stage, as planned and previewed, and applies them in order. Nothing has changed yet. If a stage fails, the ones before it stay applied."
          : rotation
          ? "Approving does this stage of the rotation and nothing else. It only ever chooses Octopushy's own keys on the guest."
          : configure
          ? "Approving runs this playbook as root on the guest, with the secrets and prepared values listed in the preview. Octopushy cannot show what it will change."
          : "Approving applies exactly this saved plan; if anything changes, a new plan needs a new approval."}
      </p>
      {plan ? <PlanCountsLine counts={plan.counts} /> : null}
      <div className="approval__print">
        <span>{fingerprintLabel(configure, pipeline)}</span>
        {planSha256 ? <Hash value={planSha256} label="Copy the approval fingerprint" /> : <span>not recorded</span>}
      </div>
      {!planSha256 ? (
        <p className="approval__missing" role="alert">
          The approval fingerprint is missing, so this run cannot be approved. Plan again.
        </p>
      ) : null}
      <div className="approval__note">
        <label htmlFor={noteId}>
          Note <span className="approval__optional">(optional)</span>
        </label>
        <textarea id={noteId} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </div>
      <div className="approval__actions">
        <button type="button" className="button button--on-colour" onClick={() => setAsking("reject")} disabled={pending}>
          <X size={16} aria-hidden="true" />
          Reject
        </button>
        <button type="button" className="button button--ink" onClick={() => setAsking("approve")} disabled={pending || !planSha256}>
          <Check size={16} aria-hidden="true" />
          Approve
        </button>
      </div>
      {asking && copy ? (
        <ConfirmDialog
          open
          title={`${copy.verb} run #${runNumber}?`}
          confirmLabel={copy.confirm}
          danger={asking === "reject"}
          pending={mutation.isPending}
          error={mutation.error}
          onClose={close}
          onConfirm={decide}
        >
          <p>{copy.body}</p>
          {asking === "approve" && planSha256 ? (
            <p className="inline-group">
              {fingerprintLabel(configure, pipeline)} <Hash value={planSha256} label="Copy the approval fingerprint" />
            </p>
          ) : null}
          {note.trim() ? <p className="break">With your note: {note.trim()}</p> : null}
        </ConfirmDialog>
      ) : null}
    </div>
  );
  if (inBlock) return body;
  return (
    <div className="vblock vblock--wait vblock--small">
      <div className="vblock__top">
        <Hand size={18} aria-hidden="true" />
        Waiting for you
      </div>
      {body}
    </div>
  );
}
