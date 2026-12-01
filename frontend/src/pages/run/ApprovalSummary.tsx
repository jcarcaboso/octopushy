import type { ReactNode } from "react";
import { useRunDiff } from "../../api/queries";
import type { RunDetail, Step } from "../../api/types";
import type { Tile } from "../../lib/changes";
import { diffTotals } from "../../lib/diff";
import { shortCommit, shortHash } from "../../lib/format";
import { isHash } from "../../lib/prepared";

/** At most this many prepared values are named; the rest are counted. */
const namedBumps = 4;

function Chip({ quiet = false, children }: { quiet?: boolean; children: ReactNode }) {
  return <li className={quiet ? "approval-chips__chip approval-chips__chip--quiet" : "approval-chips__chip"}>{children}</li>;
}

/**
 * What a configure run waiting for approval moves, in a line of chips: its workflow's version, the prepared values that
 * moved, and the repository files that changed. A chip for what stayed the same only where the data says it did. Then what
 * the approval binds to.
 */
export function ApprovalSummary({ detail, tiles, step }: { detail: RunDetail; tiles: Tile[]; step: Step }) {
  const changes = detail.run.operation === "configure" ? (detail.repositoryChanges ?? null) : null;
  const { data } = useRunDiff(detail.run.id, changes !== null);
  if (detail.run.operation !== "configure") return null;

  const chips: ReactNode[] = [];
  if (changes?.fromVersion && changes.fromVersion !== changes.toVersion) {
    chips.push(
      <Chip key="workflow">
        Workflow <b className="mono">{changes.workflowId}</b> <b>{changes.fromVersion} → {changes.toVersion}</b>
      </Chip>,
    );
  }

  const compared = tiles.filter((tile) => tile.prepared?.compared);
  const moved = compared.flatMap((tile) => tile.prepared!.items).filter((item) => item.mark !== "");
  const bumps = moved.filter((item) => item.mark === "~" && item.before !== undefined && item.after !== undefined
    && item.before !== item.after && !isHash(item.after));
  for (const item of bumps.slice(0, namedBumps)) {
    chips.push(
      <Chip key={`prepared:${item.path}`}>
        <span className="mono">{item.name}</span> <b>{item.before} → {item.after}</b>
      </Chip>,
    );
  }
  const others = moved.length - Math.min(bumps.length, namedBumps);
  if (others > 0) {
    chips.push(
      <Chip key="prepared:more">
        <b>{others}</b> other prepared {others === 1 ? "value" : "values"}
      </Chip>,
    );
  }

  if (data) {
    const totals = diffTotals(data.groups);
    chips.push(
      totals.files > 0 ? (
        <Chip key="files">
          <b>{totals.files}</b> {totals.files === 1 ? "file" : "files"},{" "}
          <span className="approval-chips__add">+{totals.additions}</span> <span className="approval-chips__del">−{totals.deletions}</span>
        </Chip>
      ) : (
        <Chip key="files" quiet>Repository files unchanged</Chip>
      ),
    );
  }
  if (changes?.fromVersion && changes.fromVersion === changes.toVersion) {
    chips.push(<Chip key="workflow" quiet>Workflow {changes.toVersion} unchanged</Chip>);
  }
  if (compared.length > 0 && moved.length === 0) chips.push(<Chip key="prepared" quiet>Prepared values unchanged</Chip>);

  const preview = detail.steps.find((s) => s.configurePreview)?.configurePreview ?? null;
  const sha = step.approval?.planSha256 ?? preview?.previewSha256 ?? null;
  const commit = preview?.commit ?? detail.run.commit;
  if (chips.length === 0 && !sha) return null;
  return (
    <div className="approval-chips">
      {chips.length > 0 ? <ul className="approval-chips__list" aria-label="What moves">{chips}</ul> : null}
      {sha ? (
        <p className="approval-chips__bound">
          Approving runs exactly preview <code className="mono" title={sha}>sha256:{shortHash(sha, 10)}</code>
          {commit ? (
            <>
              {" "}at commit <code className="mono" title={commit}>{shortCommit(commit)}</code>
            </>
          ) : null}
          . A change after this asks again.
        </p>
      ) : null}
    </div>
  );
}
