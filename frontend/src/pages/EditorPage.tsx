import { Plus } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useCreateDraft, useDrafts, useRepository } from "../api/queries";
import type { DraftSummary } from "../api/types";
import { Callout } from "../components/Callout";
import { Commit } from "../components/Mono";
import { RelativeTime } from "../components/RelativeTime";
import { StateMark } from "../components/StateMark";
import { ErrorMessage, PageSkeleton } from "../components/States";
import { plural } from "../lib/format";
import { draftStatus } from "./editor/draftStatus";
import { SysSection, TabHead } from "./system/TabHead";
import { paths } from "../lib/paths";

/** A title and the button on one line: a draft starts from the branch's current commit. */
function NewDraft({ disabled }: { disabled: boolean }) {
  const create = useCreateDraft();
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  return (
    <form
      className="sys-inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(title.trim(), { onSuccess: (detail) => navigate(paths.draft(detail.draft.id)) });
      }}
    >
      <div className="field">
        <label htmlFor="draft-title">Title</label>
        <input
          id="draft-title"
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Raise the memory of the apps VM"
          disabled={disabled}
        />
      </div>
      <button type="submit" className="button button--primary" disabled={disabled || !title.trim() || create.isPending}>
        <Plus size={15} aria-hidden="true" />
        {create.isPending ? "Starting…" : "Start a draft"}
      </button>
      <ErrorMessage error={create.error} title="The draft was not started" />
    </form>
  );
}

export function EditorPage() {
  const { data, error, isPending } = useDrafts();
  const { data: repository } = useRepository();
  const ready = Boolean(repository?.url && repository.headCommit);
  const active = data?.filter((d) => d.status !== "published") ?? [];
  const published = data?.filter((d) => d.status === "published") ?? [];

  return (
    <div className="sys-editor">
      <TabHead title="Editor" lead="Edit any file of the lab repository in a draft, then publish it as one commit." />
      <SysSection title="New draft">
        {repository && !ready ? (
          <Callout kind="info">
            Connect the lab repository on the <Link to={paths.repository}>Repository</Link> tab and wait for its first sync.
          </Callout>
        ) : (
          <p className="sys-note">
            Starts from the current commit of <code className="mono">{repository?.branch ?? "the branch"}</code>. Saving keeps
            edits in Octopushy; only publishing pushes to Git.
          </p>
        )}
        <NewDraft disabled={!ready} />
      </SysSection>
      {isPending ? (
        <PageSkeleton rows={2} />
      ) : !data ? (
        <ErrorMessage error={error} title="The drafts could not be loaded" />
      ) : (
        <>
          <SysSection title="Drafts" count={active.length} label="Drafts">
            {active.length === 0 ? <p className="sys-empty">No drafts. Start one above to edit the repository.</p> : <DraftRows drafts={active} />}
          </SysSection>
          {published.length > 0 ? (
            <SysSection title="Published" count={published.length} label="Published drafts">
              <DraftRows drafts={published} published />
            </SysSection>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Drafts as rows: the title and what it holds, its state, when it last moved. */
function DraftRows({ drafts, published = false }: { drafts: DraftSummary[]; published?: boolean }) {
  return (
    <ul className="sys-rows">
      {drafts.map((d) => {
        const status = draftStatus(d.status);
        return (
          <li key={d.id} className="sys-row sys-row--draft">
            <span className="sys-row__main">
              <Link to={paths.draft(d.id)} className="sys-row__title">
                {d.title}
              </Link>
              <span className="sys-row__sub">
                {published ? "commit " : "from "}
                <Commit commit={d.publishedCommit ?? d.baseCommit} />
                {d.changedFiles !== null && d.changedFiles !== undefined ? ` · ${plural(d.changedFiles, "changed file")}` : null}
              </span>
            </span>
            <span className="sys-row__state">
              <StateMark status={status.status} label={status.label} />
              {d.behind ? <StateMark status="slow" label="Behind" /> : null}
            </span>
            <span className="sys-row__end">
              <RelativeTime value={d.publishedAt ?? d.updatedAt} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}
