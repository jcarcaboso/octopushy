import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { useRunDiff } from "../../api/queries";
import type { RunDetail, RunDiffFile, RunDiffGroup } from "../../api/types";
import { Badge } from "../../components/Badge";
import { Skeleton, ErrorMessage } from "../../components/States";
import { parsePatch, patchLines, shortPath, versionRange, type DiffLine } from "../../lib/diff";

/** A file longer than this starts folded, as does every file past the first few. */
const foldLines = 40;
const openFiles = 3;

const signs: Record<DiffLine["kind"], string> = { add: "+", del: "−", context: " ", note: "" };

/** One file's hunks, each line with its old and new numbers, and a sign that says what it is besides its colour. */
function Patch({ patch, label }: { patch: string; label: string }) {
  const hunks = parsePatch(patch);
  return (
    <div className="file-diff__body" role="region" aria-label={label} tabIndex={0}>
      <table className="file-diff__table">
        <tbody>
          {hunks.map((hunk, h) => [
            hunk.header ? (
              <tr key={`h${h}`} className="file-diff__hunk">
                <td colSpan={4}>
                  {hunk.header}
                  {hunk.section ? <span className="file-diff__section"> {hunk.section}</span> : null}
                </td>
              </tr>
            ) : null,
            ...hunk.lines.map((line, i) => (
              <tr key={`${h}-${i}`} className={`file-diff__line file-diff__line--${line.kind}`} data-kind={line.kind}>
                <td className="file-diff__num">{line.old ?? ""}</td>
                <td className="file-diff__num">{line.new ?? ""}</td>
                <td className="file-diff__sign" aria-hidden={line.kind === "context" ? true : undefined}>{signs[line.kind]}</td>
                <td className="file-diff__text">{line.text}</td>
              </tr>
            )),
          ])}
        </tbody>
      </table>
    </div>
  );
}

function Counts({ file }: { file: RunDiffFile }) {
  if (file.binary) return <span className="file-diff__counts">binary</span>;
  return (
    <span className="file-diff__counts num">
      <span className="file-diff__add">+{file.additions}</span> <span className="file-diff__del">−{file.deletions}</span>
    </span>
  );
}

const statusBadges: Record<string, { label: string; tone: "success" | "danger" }> = {
  added: { label: "new", tone: "success" },
  deleted: { label: "deleted", tone: "danger" },
};

function FileDiff({ file, folders, folded }: { file: RunDiffFile; folders: string[]; folded: boolean }) {
  const [open, setOpen] = useState(!folded);
  const bodyId = useId();
  const path = shortPath(file.path, folders);
  const badge = statusBadges[file.status];
  const canOpen = file.patch !== null && file.patch !== "";
  const head = (
    <>
      <span className="file-diff__path mono" title={file.path}>{path}</span>
      {badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : <span />}
      <Counts file={file} />
    </>
  );
  return (
    <div className="file-diff">
      {canOpen ? (
        <button type="button" className="file-diff__head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((on) => !on)}>
          {head}
          <ChevronRight className="run-chevron" size={15} aria-hidden="true" />
        </button>
      ) : (
        <div className="file-diff__head">
          {head}
          <span />
        </div>
      )}
      {canOpen && open ? (
        <div id={bodyId}>
          <Patch patch={file.patch!} label={file.path} />
        </div>
      ) : null}
      {file.binary ? <p className="file-diff__note">A binary file: its content is not shown.</p> : null}
      {file.truncated ? (
        <p className="file-diff__note">
          {file.patch ? "Cut short: the rest of this file's changes is past what Octopushy shows." : "Not shown: past what Octopushy shows of a run's files."}
        </p>
      ) : null}
    </div>
  );
}

function groupTitle(group: RunDiffGroup) {
  const count = group.files.length + group.omitted;
  const files = `${count} ${count === 1 ? "file" : "files"}`;
  if (group.kind === "guest") {
    return (
      <>
        This guest <span className="run-files__sub">
          <span className="mono">{group.label}</span> · {files}
        </span>
      </>
    );
  }
  const versions = versionRange(group.fromVersion, group.toVersion);
  return (
    <>
      Workflow <span className="mono">{group.label}</span>{" "}
      <span className="run-files__sub">
        {versions && group.fromVersion !== group.toVersion ? `${versions} · ` : ""}
        {files}
      </span>
    </>
  );
}

function sectionTitle(status: string, finished: boolean) {
  if (status === "awaiting-approval") return "Files that change";
  return finished ? "Files that changed" : "Files that change";
}

/**
 * The repository's text that changed since the guest's last applied run, file by file: the guest's folder, then its
 * workflow's. Nothing for a run that recorded no range, as a guest's first run or one made before they were kept.
 */
export function RunFiles({ detail, finished }: { detail: RunDetail; finished: boolean }) {
  const recorded = detail.run.operation === "configure" && !!detail.repositoryChanges;
  const { data, error, isPending } = useRunDiff(detail.run.id, recorded);
  if (!recorded) return null;
  const groups = data?.groups.filter((group) => group.files.length + group.omitted > 0) ?? [];
  if (data && groups.length === 0) return null;
  // Where each file is among all of them, so only the first few start open.
  const order = new Map(groups.flatMap((group) => group.files).map((file, i) => [file, i]));
  return (
    <section className="run-section" aria-labelledby="run-files-title">
      <h2 id="run-files-title" className="run-section__title">{sectionTitle(detail.run.status, finished)}</h2>
      {isPending ? <Skeleton height={48} /> : null}
      {error ? <ErrorMessage error={error} title="The files could not be read" /> : null}
      {groups.map((group) => (
        <div key={`${group.kind}:${group.label}`} className="run-files__group" role="group" aria-label={group.kind === "guest" ? "This guest" : `Workflow ${group.label}`}>
          <h3 className="run-files__title">{groupTitle(group)}</h3>
          {group.files.map((file) => {
            const folded = order.get(file)! >= openFiles || patchLines(file.patch) > foldLines;
            return <FileDiff key={file.path} file={file} folders={group.paths} folded={folded} />;
          })}
          {group.omitted > 0 ? (
            <p className="file-diff__note">
              And {group.omitted} more {group.omitted === 1 ? "file" : "files"}, past what Octopushy lists.
            </p>
          ) : null}
        </div>
      ))}
      <p className="run-section__note">The repository's own text at the two commits. What the guest has now is not read.</p>
    </section>
  );
}
