import type { ReactNode } from "react";
import type { RunDetail, Step } from "../../api/types";
import { useRunFailure } from "../../components/panel/useRunFailure";
import { RelativeTime } from "../../components/RelativeTime";
import { StateMark } from "../../components/StateMark";
import { useNow } from "../../components/useNow";
import { WaitingNote } from "../../components/WaitingNote";
import { statusStyle } from "../../components/status";
import type { Tile } from "../../lib/changes";
import { humanize } from "../../lib/format";
import { headlineImage, imageChanges } from "../../lib/images";
import { elapsed, formatClock, formatDuration } from "../../lib/time";
import { ApprovalPanel } from "./ApprovalPanel";
import { ApprovalSummary } from "./ApprovalSummary";
import { approvalProps } from "./approval";
import { Emphasized, LevelChip } from "./RunChanges";
import { blockTone, decisionNote, lastSegment, stepTitle } from "./steps";

const doneTitles: Record<string, string> = {
  pipeline: "Deployed",
  provision: "Applied",
  configure: "Configured",
  retire: "Retired",
  "rotate-access": "Key rotated",
};

function verdictTitle(status: string, operation: string): string {
  if (status === "succeeded") return doneTitles[operation] ?? statusStyle(status).label;
  if (status === "awaiting-approval") return "Waiting for you";
  return statusStyle(status).label;
}

/** The most telling before → after of the plans: a destructive one first, else the first. */
function tileHeadline(tiles: Tile[]): Tile | null {
  const transitions = tiles.filter((tile) => tile.value.includes(" → "));
  return transitions.find((tile) => tile.tone === "danger") ?? transitions[0] ?? null;
}

function Headline({ detail, tiles }: { detail: RunDetail; tiles: Tile[] }) {
  const image = detail.images && detail.images.length > 0
    ? headlineImage(imageChanges(detail.images), lastSegment(detail.run.address))
    : null;
  if (image) {
    const { change, others } = image;
    return (
      <div className="verdict__headline">
        <span className="verdict__bump mono">
          {change.before !== null ? (
            <>
              <span className={change.after === null ? "verdict__old verdict__old--gone" : "verdict__old"}>{change.before}</span>
              {change.after !== null ? <span className="verdict__arrow" aria-label="to">→</span> : null}
            </>
          ) : null}
          {change.after !== null ? (
            <span className="verdict__new">
              <Emphasized before={change.before} after={change.after} />
            </span>
          ) : null}
        </span>
        <LevelChip level={change.level} />
        <span className="verdict__what">
          <span className="mono">{lastSegment(change.repository)}</span>
          {others > 0 ? ` and ${others} other ${others === 1 ? "image" : "images"}` : null}
        </span>
      </div>
    );
  }
  // A playbook run is about the first thing it prepared differently from the last run.
  const changed = tiles.flatMap((t) => (t.prepared?.compared ? t.prepared.items : [])).filter((item) => item.mark !== "");
  const thing = changed.find((item) => item.mark === "~" && item.before !== undefined && item.after !== undefined && item.before !== item.after);
  if (thing?.before !== undefined && thing.after !== undefined) {
    const others = changed.length - 1;
    // Two long versions side by side do not fit a line at the size of "32 → 64 GiB".
    const long = thing.before.length + thing.after.length > 28;
    return (
      <div className="verdict__headline">
        <span className={long ? "verdict__bump verdict__bump--long mono" : "verdict__bump mono"}>
          <span className="verdict__old">{thing.before}</span>
          <span className="verdict__arrow" aria-label="to">→</span>
          <span className="verdict__new">
            <Emphasized before={thing.before} after={thing.after} />
          </span>
        </span>
        <span className="verdict__what">
          <span className="mono">{thing.name}</span>
          {others > 0 ? ` and ${others} other${others === 1 ? "" : "s"}` : null}
        </span>
      </div>
    );
  }
  const tile = tileHeadline(tiles);
  if (!tile) return null;
  const [before, rest] = tile.value.split(" → ");
  const unit = /^(\S+) ([A-Za-z]+)$/.exec(rest);
  const after = unit ? unit[1] : rest;
  return (
    <div className="verdict__headline">
      <span className="verdict__bump mono">
        <span className="verdict__old">{before}</span>
        <span className="verdict__arrow" aria-label="to">→</span>
        <span className="verdict__new">
          <Emphasized before={before} after={after} />
        </span>
        {unit ? <span className="verdict__unit">{unit[2]}</span> : null}
      </span>
      <span className="verdict__what">
        {tile.label}
        {tile.sub ? ` · ${tile.sub}` : ""}
      </span>
    </div>
  );
}

function Meta({ detail, waitingStep }: { detail: RunDetail; waitingStep: Step | undefined }) {
  const now = useNow();
  const run = detail.run;
  const decided = detail.steps.filter((s) => s.kind === "approval" && s.approval?.decision).at(-1);
  const decision = decided ? decisionNote(decided) : null;
  const duration = elapsed(run.startedAt, run.finishedAt, now);
  let when: ReactNode;
  if (run.finishedAt) {
    when = (
      <>
        finished <RelativeTime value={run.finishedAt} />
        {duration !== null ? <span className="num"> · took {formatDuration(duration)}</span> : null}
      </>
    );
  } else if (waitingStep?.startedAt) {
    when = (
      <>
        asked <RelativeTime value={waitingStep.startedAt} />
      </>
    );
  } else if (run.startedAt) {
    when = (
      <>
        started <RelativeTime value={run.startedAt} />
      </>
    );
  } else {
    when = (
      <>
        created <RelativeTime value={run.createdAt} />
      </>
    );
  }
  return (
    <p className="verdict__meta">
      {when}
      {decision ? <span> · {decision}</span> : null}
    </p>
  );
}

/**
 * Why the run stopped, in words: the first line of the failed attempt's error large, where it failed, the step's own
 * detail, the whole error when it runs longer, and the last lines of its log.
 */
function Failure({ step, run }: { step: Step; run: RunDetail["run"] }) {
  const attempt = [...step.attempts].sort((a, b) => a.number - b.number).at(-1);
  const error = attempt?.error ?? null;
  const tail = useRunFailure(run);
  // The step's own sentence reads better than a tool's error, which follows it word for word.
  const cause = step.detail ?? run.detail ?? error?.trim().split("\n")[0] ?? "The step failed without saying why.";
  return (
    <>
      <p className={cause.length > 70 ? "verdict__cause verdict__cause--long" : "verdict__cause"}>{cause}</p>
      <p className="verdict__where">
        Failed at <strong>{stepTitle(step)}</strong>
      </p>
      {error && error.trim() !== cause ? <pre className="verdict__error">{error.trim()}</pre> : null}
      {tail && tail.lines.length > 0 ? (
        <pre className="verdict__log" aria-label="The log's last lines">
          {tail.lines.map((line) => (
            <span key={line.sequence} className={line.stream === "stderr" ? "verdict__err" : undefined}>
              <span className="verdict__time">{formatClock(line.unixMs)}</span> {line.text}
              {"\n"}
            </span>
          ))}
        </pre>
      ) : null}
    </>
  );
}



/** The run names its current step by name only; a stage tells apart steps of the same name. */
function currentStepTitle(steps: Step[], name: string): string {
  const named = steps.filter((s) => s.name === name);
  const step = named.find((s) => s.status === "running" || s.status === "assigned" || s.status === "blocked") ?? named[0];
  return step ? stepTitle(step) : humanize(name);
}

interface Props {
  detail: RunDetail;
  tiles: Tile[];
  live: boolean;
  /** The uncertain notice, when there is one. */
  notice?: ReactNode;
  actions: ReactNode;
}

/** The top of a run's page: how it ended or where it stands, the change it makes, and what can be done. */
export function RunVerdict({ detail, tiles, live, notice, actions }: Props) {
  const run = detail.run;
  const block = blockTone(run.status);
  const steps = [...detail.steps].sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
  const waitingStep = steps.find((s) => s.kind === "approval" && s.status === "awaiting-approval");
  const failedStep = run.status === "failed" ? steps.find((s) => s.status === "failed") : undefined;
  // A configure run waiting for approval says what moves in its chips, the headline's change among them.
  const chips = run.operation === "configure" && run.status === "awaiting-approval" && waitingStep !== undefined;
  return (
    <section
      className={block ? `vblock verdict${block === "wait" ? " vblock--wait" : ""}` : "vpanel verdict"}
      data-tone={block ?? statusStyle(run.status).state}
      aria-label="Summary"
    >
      <div className="vblock__top">
        <StateMark status={run.status} label={verdictTitle(run.status, run.operation)} />
        {run.currentStep && live && !waitingStep ? <span className="verdict__step">at {currentStepTitle(steps, run.currentStep)}</span> : null}
        {live ? (
          <span className="verdict__live">
            <span className="live-dot" aria-hidden="true" /> Updating
          </span>
        ) : null}
      </div>
      {failedStep ? <Failure step={failedStep} run={run} /> : chips ? null : <Headline detail={detail} tiles={tiles} />}
      {/* The approval below prints the waiting step's detail, which is usually the run's too; a failure says its own. */}
      {run.detail && run.detail !== waitingStep?.detail && !failedStep ? <p className="verdict__text">{run.detail}</p> : null}
      {run.waiting && run.waiting !== run.detail ? (
        <p className="verdict__text">
          <WaitingNote text={run.waiting} />
        </p>
      ) : null}
      <Meta detail={detail} waitingStep={waitingStep} />
      {notice}
      {waitingStep ? (
        <>
          {chips ? <ApprovalSummary detail={detail} tiles={tiles} step={waitingStep} /> : null}
          <ApprovalPanel {...approvalProps(detail, waitingStep)} overview={[]} inBlock />
        </>
      ) : null}
      {actions ? <div className="verdict__actions">{actions}</div> : null}
    </section>
  );
}
