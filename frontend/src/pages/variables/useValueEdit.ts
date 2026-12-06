import { useState } from "react";
import { useSetVariable, useStageVariable } from "../../api/queries";
import type { Variable } from "../../api/types";

export type EditMode = "modify" | "update";
/** An edit keeps the version it started from: a refetch must not move what the save is checked against. */
type Edit = { mode: EditMode; base?: string; text: string; version: number };

/**
 * A draft of a key's value: Modify (from the active value) or Update (from nothing). Held by whoever renders
 * EditValue, so the draft outlives switching away from it, as the entry pane's tabs do.
 */
export function useValueEdit(entry: Variable) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [note, setNote] = useState("");
  const save = useSetVariable();
  const stage = useStageVariable();
  const changed = edit ? (edit.base === undefined ? edit.text !== "" : edit.text !== edit.base) : false;
  const stale = edit !== null && edit.version !== entry.version;

  function start(mode: EditMode, base?: string) {
    setEdit({ mode, base, text: base ?? "", version: entry.version });
  }

  function stop() {
    setEdit(null);
    setNote("");
    save.reset();
    stage.reset();
  }

  return { edit, setEdit, note, setNote, save, stage, changed, stale, start, stop };
}

export type ValueEdit = ReturnType<typeof useValueEdit>;
