import type { ReactNode } from "react";
import { ApiError } from "../../api/client";
import type { Variable } from "../../api/types";
import { Callout } from "../../components/Callout";
import { ConflictNote } from "./ConflictNote";
import { FormatLine, ValueEditor } from "./ValueText";
import type { ValueEdit } from "./useValueEdit";

interface Props {
  entry: Variable;
  draft: ValueEdit;
  /** Saved: null when the value became active, else the candidate version it was saved as. The draft is closed first. */
  onSaved: (candidate: number | null) => void;
  onRefresh: () => void;
  /** What a new active version reaches, in place of the general sentence. */
  affected?: ReactNode;
}

/** Modify or Update a key's value: saved as the next version and active at once, or for a secret as a candidate. */
export function EditValue({ entry, draft, onSaved, onRefresh, affected }: Props) {
  const { edit: current, setEdit, note, setNote, save, stage, changed, stale, stop } = draft;
  if (!current) return null;
  const secret = entry.visibility === "secret";
  const multi = entry.lines !== null && entry.lines > 1;

  function saveActive() {
    if (!current || !changed || current.text === "" || save.isPending || stale) return;
    save.mutate(
      {
        key: entry.key,
        value: current.text,
        visibility: entry.visibility,
        description: entry.description,
        note: note.trim() || null,
        expectedCurrentVersion: current.version,
      },
      {
        onSuccess: () => {
          stop();
          onSaved(null);
        },
      },
    );
  }

  function saveCandidate() {
    if (!current || !changed || current.text === "" || stage.isPending) return;
    stage.mutate(
      { key: entry.key, value: current.text, description: entry.description },
      {
        onSuccess: (body) => {
          stop();
          onSaved(body.version);
        },
      },
    );
  }

  const error = save.error || stage.error;
  const pending = save.isPending || stage.isPending;
  const blocked = !changed || current.text === "" || pending;
  const conflict = error instanceof ApiError && error.status === 409 ? error.message : null;
  return (
    <div className="vars-edit">
      <p className="muted small">
        {current.mode === "modify" ? (
          <>
            <strong className="vars-strong">Modify.</strong> Starts from v{current.version}
            {stale ? "" : ", the active value"}. Change the lines you need.
          </>
        ) : (
          <>
            <strong className="vars-strong">Update.</strong> Replaces the whole value. Paste it, or drop a file on the box.
          </>
        )}
      </p>
      <ValueEditor
        label="Value"
        value={current.text}
        onChange={(text) => setEdit({ ...current, text })}
        placeholder={current.mode === "update" ? "Paste the new value" : undefined}
        minRows={multi ? 10 : 3}
        autoFocus
        describedBy="vars-edit-format"
      />
      <FormatLine id="vars-edit-format" value={current.text} base={current.base} />
      <div className="vars-save">
        <input
          className="vars-save__note"
          aria-label="Note, optional"
          placeholder="Note, optional"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          autoComplete="off"
        />
        <span className="vars-save__buttons">
          {secret ? (
            <button type="button" className="link-button small" onClick={saveCandidate} disabled={blocked}>
              Save as a candidate
            </button>
          ) : null}
          <button type="button" className="button" onClick={stop} disabled={pending}>
            Cancel
          </button>
          <button type="button" className="button button--primary" onClick={saveActive} disabled={blocked || stale}>
            {save.isPending ? "Saving…" : "Save and make active"}
          </button>
        </span>
      </div>
      <p className="muted small">
        Saved as v{entry.latestVersion + 1} and active right away.
        {affected ?? (entry.usedBy.length > 0 ? " Guests and services that follow this key get a setup run." : null)}
      </p>
      {stale ? (
        <Callout
          kind="warning"
          title={conflict ?? `v${entry.version} became active while you were editing.`}
          alert
          actions={
            <button
              type="button"
              className="button button--small"
              onClick={() => {
                save.reset();
                stage.reset();
                setEdit({ ...current, version: entry.version });
              }}
            >
              Continue from v{entry.version}
            </button>
          }
        >
          Your draft started from v{current.version} and holds nothing of what v{entry.version} changed. Continue only if it should
          replace v{entry.version}.
        </Callout>
      ) : conflict !== null ? (
        <ConflictNote
          message={conflict}
          onRefresh={() => {
            save.reset();
            stage.reset();
            onRefresh();
          }}
        />
      ) : null}
      {error && conflict === null ? (
        <Callout kind="danger" title={stage.error ? "The candidate could not be saved." : "The value could not be saved."} alert>
          Try again or reload the page. Submitted values are not shown in error messages.
        </Callout>
      ) : null}
    </div>
  );
}
