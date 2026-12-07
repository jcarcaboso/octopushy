import { Check, ChevronRight, Hand, OctagonX, TriangleAlert, X } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useApproveSteps, useRun, useRuns } from "../api/queries";
import type { RunSummary } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FilterChip, Filters, FilterSelect, ListHead } from "../components/list";
import { RelativeTime } from "../components/RelativeTime";
import { RunDecisionDialog } from "../components/RunDecision";
import { StateMark } from "../components/StateMark";
import { EmptyState, ErrorMessage, PageSkeleton, Spinner } from "../components/States";
import { runStatuses, statusStyle } from "../components/status";
import { useNow } from "../components/useNow";
import { paths } from "../lib/paths";
import type { RunDecisionKind } from "../lib/runDecisions";
import { reasonShort, runProgress, runSection, runTarget, runTitle, type RunProgress, type RunSection, type RunTarget } from "../lib/runs";
import { RunPlaces, RunTile } from "./run/subject";

const sections: { id: RunSection; title: string }[] = [
  { id: "waiting", title: "Waiting for you" },
  { id: "attention", title: "Needs attention" },
  { id: "progress", title: "In progress" },
  { id: "earlier", title: "Earlier" },
];

const types: { value: string | null; label: string; type?: RunTarget["type"] }[] = [
  { value: null, label: "All" },
  { value: "machine", label: "Machines", type: "Machine" },
  { value: "service", label: "Services", type: "Service" },
];

/** Finished runs shown at most; the list comes newest first, so these are the latest. */
const earlierLimit = 50;

type Decision = { kind: RunDecisionKind; run: RunSummary };

/** The run's steps as segments, one per step that was not skipped, described in words for a screen reader. */
function StageTrack({ progress }: { progress: RunProgress }) {
  if (progress.segments.length === 0) return null;
  return (
    <span className="rtrack" role="img" aria-label={progress.description}>
      {progress.segments.map((tone, i) => (
        <span key={i} className="rtrack__seg" data-tone={tone} />
      ))}
    </span>
  );
}

/** The state in its word: a run under way says the step it is at, a failed one where it failed. */
function stateLabel(run: RunSummary, progress: RunProgress): string | undefined {
  if (run.status === "running" || run.status === "failed") return progress.label;
  return undefined;
}

function CancelButton({ name, onDecide }: { name: string; onDecide: (kind: RunDecisionKind) => void }) {
  return (
    <button type="button" className="button button--small" onClick={() => onDecide("cancel")} aria-label={`Cancel ${name}`}>
      Cancel
    </button>
  );
}

/** Cancel where the run can be cancelled, Force stop where its agent can stop it, as on the run's page. */
function ProgressActions({ run, name, onDecide }: { run: RunSummary; name: string; onDecide: (kind: RunDecisionKind) => void }) {
  // Only the run's detail says whether it can be force stopped.
  const { data } = useRun(run.id);
  return (
    <>
      {run.canCancel ? <CancelButton name={name} onDecide={onDecide} /> : null}
      {data?.canForceStop ? (
        <button type="button" className="button button--small button--stop" onClick={() => onDecide("stop")} aria-label={`Force stop ${name}`}>
          <OctagonX size={15} aria-hidden="true" />
          Force stop
        </button>
      ) : null}
    </>
  );
}

function RunRow({ run, now, onDecide }: { run: RunSummary; now: number; onDecide: (decision: Decision) => void }) {
  const target = runTarget(run);
  const progress = runProgress(run, now);
  const name = `${runTitle(run)} ${target.name}`;
  const decide = (kind: RunDecisionKind) => onDecide({ kind, run });
  const section = runSection(run.status);
  const navigate = useNavigate();
  // The whole row opens the run, unless the click was on a control or ended a text selection.
  const open = (event: MouseEvent<HTMLLIElement>) => {
    if ((event.target as Element).closest("a, button") || window.getSelection()?.toString()) return;
    navigate(paths.run(run.id));
  };
  const step = progress.approval;
  return (
    <li className="rrow" data-section={section} onClick={open}>
      <RunTile run={run} />
      <div className="rrow__main">
        <Link to={paths.run(run.id)} className="rrow__title">
          <span className="rrow__num">#{run.number}</span> {name}
        </Link>
        <div className="rrow__sub">
          <RunPlaces run={run} />
          {progress.note ? <span className="rrow__note" title={progress.note}>{progress.note}</span> : null}
          <span className="adv rrow__reason">{reasonShort(run.reason)}</span>
        </div>
      </div>
      <div className="rrow__state">
        {/* In the yellow block a run that waits for approval needs no word to say so. */}
        {step ? null : <StateMark status={run.status} label={stateLabel(run, progress)} variant={run.status === "succeeded" ? "quiet" : "plain"} />}
        {/* A run that went through every step has nothing for the track to show. */}
        {run.status === "succeeded" ? null : <StageTrack progress={progress} />}
      </div>
      <span className="rrow__when">
        <RelativeTime value={run.createdAt} />
      </span>
      <div className="rrow__actions">
        {step ? (
          <>
            <Link className="button button--small wbtn" to={paths.run(run.id)} aria-label={`Review ${name}`}>
              Review
            </Link>
            <button type="button" className="button button--small wbtn" onClick={() => decide("reject")} aria-label={`Reject ${name}`}>
              <X size={15} aria-hidden="true" />
              Reject
            </button>
            <button
              type="button"
              className="button button--small wbtn wbtn--ink"
              onClick={() => decide("approve")}
              disabled={!step.planSha256}
              title={step.planSha256 ? undefined : "The approval fingerprint is missing. Plan again."}
              aria-label={`Approve ${name}`}
            >
              <Check size={15} aria-hidden="true" />
              Approve
            </button>
          </>
        ) : section === "progress" ? (
          <ProgressActions run={run} name={name} onDecide={decide} />
        ) : section === "attention" && run.canCancel ? (
          // A blocked run can be cancelled too; nothing runs on an agent there, so there is no Force stop.
          <CancelButton name={name} onDecide={decide} />
        ) : null}
      </div>
    </li>
  );
}

export function RunsPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status");
  const type = params.get("type");
  const node = params.get("node");
  const search = params.get("q") ?? "";
  const { data, error, isPending, isFetching, isPlaceholderData } = useRuns(status);
  const now = useNow();
  const [closed, setClosed] = useState<Partial<Record<RunSection, boolean>>>({});
  const [decision, setDecision] = useState<Decision | null>(null);
  const approveAll = useApproveSteps();
  // The runs and fingerprints as the dialog opened with them: a refetch while it is open must not add a run the
  // operator did not see, nor change what is approved.
  const [approvingAll, setApprovingAll] = useState<typeof approvable | null>(null);

  const set = (key: string, value: string | null) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );

  const runs = data ?? [];
  const nodes = [...new Set(runs.map((r) => runTarget(r).node).filter((n): n is string => n !== null))].sort();
  if (node && !nodes.includes(node)) nodes.unshift(node);
  const wanted = types.find((t) => t.value === type)?.type;
  const text = search.trim().toLowerCase();
  const shown = runs.filter((run) => {
    const target = runTarget(run);
    return (!wanted || target.type === wanted) && (!node || target.node === node) && (!text || run.address.toLowerCase().includes(text));
  });
  const filtered = Boolean(status || wanted || node || text);
  // Every run shown that waits on an approval it can take now; the filters narrow it like the list.
  const approvable = shown
    .map((run) => ({ run, progress: runProgress(run, now) }))
    .filter(({ progress }) => progress.approval?.planSha256);

  const closeApproveAll = () => {
    setApprovingAll(null);
    approveAll.reset();
  };
  const confirmApproveAll = () =>
    approveAll.mutate(
      (approvingAll ?? []).map(({ run, progress }) => ({
        runId: run.id,
        stepId: progress.approval!.id,
        planSha256: progress.approval!.planSha256,
        note: null,
        label: `#${run.number}`,
      })),
      { onSuccess: () => setApprovingAll(null) },
    );

  return (
    <div className="list-page runs-page">
      <ListHead kind="run" title="Runs" />
      <Filters
        end={
          <>
            {isFetching && isPlaceholderData ? <Spinner label="Loading runs" /> : null}
            <input
              type="search"
              className="runs-search"
              aria-label="Filter by machine or service"
              placeholder="Machine or service"
              value={search}
              onChange={(e) => set("q", e.target.value || null)}
            />
          </>
        }
      >
        {types.map((t) => (
          <FilterChip key={t.label} pressed={type === t.value} onClick={() => set("type", t.value)}>
            {t.label}
          </FilterChip>
        ))}
        <FilterSelect
          label="Node"
          value={node ?? ""}
          idle=""
          options={[["", "All nodes"] as const, ...nodes.map((n) => [n, n] as const)]}
          onChange={(v) => set("node", v || null)}
        />
        <FilterSelect
          label="Status"
          value={status ?? ""}
          idle=""
          options={[["", "Any state"] as const, ...runStatuses.map((s) => [s, statusStyle(s).label] as const)]}
          onChange={(v) => set("status", v || null)}
        />
      </Filters>
      {isPending ? (
        <PageSkeleton rows={1} />
      ) : !data ? (
        <ErrorMessage error={error} title="The runs could not be loaded" />
      ) : shown.length === 0 ? (
        <EmptyState
          title={filtered ? "No runs match these filters" : "No runs yet"}
          actions={
            filtered ? (
              <Link to={paths.runs} className="button button--small">
                Clear the filters
              </Link>
            ) : undefined
          }
        >
          {filtered ? null : "Runs start when a revision changes a machine or a service, or by hand with Plan now."}
        </EmptyState>
      ) : (
        <div className="runs">
          {sections.map((section) => {
            const all = shown.filter((run) => runSection(run.status) === section.id);
            if (all.length === 0) return null;
            // Runs that need the operator or are still moving are always all shown; only the finished ones are cut.
            const rows = section.id === "earlier" ? all.slice(0, earlierLimit) : all;
            const waiting = section.id === "waiting";
            const attention = section.id === "attention";
            return (
              <details
                key={section.id}
                className={waiting ? "rsec rsec--wait" : attention ? "rsec rsec--attention" : "rsec"}
                open={!closed[section.id]}
                onToggle={(e) => {
                  const open = e.currentTarget.open;
                  setClosed((current) => ({ ...current, [section.id]: !open }));
                }}
              >
                <summary className="rsec__head">
                  <ChevronRight className="rsec__chevron" size={16} aria-hidden="true" />
                  {waiting ? <Hand size={20} aria-hidden="true" /> : null}
                  {attention ? <TriangleAlert className="rsec__icon" size={20} aria-hidden="true" /> : null}
                  <h2>{section.title}</h2>
                  <span className="rsec__n">{rows.length}</span>
                  {waiting && approvable.length > 1 ? (
                    <button
                      type="button"
                      className="button button--small wbtn wbtn--ink rsec__action"
                      onClick={(e) => {
                        // A click inside the summary would fold the section too.
                        e.preventDefault();
                        setApprovingAll(approvable);
                      }}
                    >
                      <Check size={15} aria-hidden="true" />
                      Approve all {approvable.length}
                    </button>
                  ) : null}
                </summary>
                <ul className="rlist" aria-label={section.title}>
                  {rows.map((run) => (
                    <RunRow key={run.id} run={run} now={now} onDecide={setDecision} />
                  ))}
                </ul>
                {all.length > rows.length ? <p className="rsec__more">The latest {rows.length} are shown. Filter to find an older run.</p> : null}
              </details>
            );
          })}
        </div>
      )}
      {data && error ? <ErrorMessage error={error} title="Showing the last data; refreshing failed" /> : null}
      {approvingAll && approvingAll.length > 0 ? (
        <ConfirmDialog
          open
          title={`Approve ${approvingAll.length} runs?`}
          confirmLabel={`Approve ${approvingAll.length}`}
          pending={approveAll.isPending}
          error={approveAll.error}
          onClose={closeApproveAll}
          onConfirm={confirmApproveAll}
        >
          <ul className="approve-all">
            {approvingAll.map(({ run, progress }) => (
              <li key={run.id}>
                <Link to={paths.run(run.id)}>#{run.number}</Link>{" "}
                <strong>
                  {runTitle(run)} {runTarget(run).name}
                </strong>
                {progress.note ? <span className="muted">: {progress.note}</span> : null}
              </li>
            ))}
          </ul>
          <p>Each run applies what it planned or previewed, exactly as recorded. A run whose approval is refused stays waiting.</p>
        </ConfirmDialog>
      ) : null}
      {decision ? <RunDecisionDialog kind={decision.kind} run={decision.run} onClose={() => setDecision(null)} /> : null}
    </div>
  );
}
