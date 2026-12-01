import type { RunDiffGroup } from "../api/types";

/** One line of a hunk, with its numbers in the old and the new file; a line only on one side has no number on the other. */
export interface DiffLine {
  kind: "add" | "del" | "context" | "note";
  old: number | null;
  new: number | null;
  text: string;
}

export interface Hunk {
  /** The `@@ -a,b +c,d @@` part, as Git printed it. */
  header: string;
  /** What Git printed after the header, such as the enclosing section. */
  section: string;
  lines: DiffLine[];
}

const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

/**
 * The hunks of one file's unified diff, numbered from their headers. The text is the repository's: it is only split into
 * lines and numbered, never interpreted. A line before the first header, or one Git did not mark, is kept as a note.
 */
export function parsePatch(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  const lines = patch.endsWith("\n") ? patch.slice(0, -1).split("\n") : patch.split("\n");
  for (const line of patch === "" ? [] : lines) {
    const header = hunkHeader.exec(line);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      current = { header: line.slice(0, line.indexOf("@@", 2) + 2), section: header[3], lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current) {
      current = { header: "", section: "", lines: [] };
      hunks.push(current);
    }
    const sign = line[0];
    const text = line.slice(1);
    if (sign === "+") current.lines.push({ kind: "add", old: null, new: newLine++, text });
    else if (sign === "-") current.lines.push({ kind: "del", old: oldLine++, new: null, text });
    else if (sign === " ") current.lines.push({ kind: "context", old: oldLine++, new: newLine++, text });
    else current.lines.push({ kind: "note", old: null, new: null, text: line });
  }
  return hunks;
}

/** How many lines a patch shows, its headers included. */
export function patchLines(patch: string | null): number {
  if (!patch) return 0;
  return patch.split("\n").length - (patch.endsWith("\n") ? 1 : 0);
}

export interface DiffTotals {
  files: number;
  additions: number;
  deletions: number;
}

/** The files, added and deleted lines of every group, the files past the limit counted with the rest. */
export function diffTotals(groups: RunDiffGroup[]): DiffTotals {
  const files = groups.flatMap((group) => group.files);
  return {
    files: files.length + groups.reduce((sum, group) => sum + group.omitted, 0),
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}

/** A file's path within the folder of its group it is under, such as `guest.yaml`; the whole path when it is under none. */
export function shortPath(path: string, folders: string[]): string {
  const folder = folders.filter((f) => path.startsWith(`${f}/`)).sort((a, b) => b.length - a.length)[0];
  return folder ? path.slice(folder.length + 1) : path;
}

/** The workflow's versions as a range, such as `1.5 → 1.6`, or the one version when it did not change or the first is unknown. */
export function versionRange(from: string | null | undefined, to: string | null | undefined): string | null {
  if (!to) return null;
  return from && from !== to ? `${from} → ${to}` : to;
}
