import { expect, it } from "vitest";
import { diffTotals, parsePatch, patchLines, shortPath, versionRange } from "./diff";

it("numbers each line from its hunk's header, old and new apart", () => {
  const hunks = parsePatch([
    "@@ -3,4 +3,5 @@ [Service]",
    " setup:",
    "-  workflow: dns@1.5",
    "+  workflow: dns@1.6",
    "+  pinned: true",
    "   inputs:",
    "@@ -40 +41,0 @@",
    "-gone",
    "\\ No newline at end of file",
    "",
  ].join("\n"));
  expect(hunks.map((h) => [h.header, h.section])).toEqual([["@@ -3,4 +3,5 @@", "[Service]"], ["@@ -40 +41,0 @@", ""]]);
  expect(hunks[0].lines).toEqual([
    { kind: "context", old: 3, new: 3, text: "setup:" },
    { kind: "del", old: 4, new: null, text: "  workflow: dns@1.5" },
    { kind: "add", old: null, new: 4, text: "  workflow: dns@1.6" },
    { kind: "add", old: null, new: 5, text: "  pinned: true" },
    { kind: "context", old: 5, new: 6, text: "  inputs:" },
  ]);
  expect(hunks[1].lines).toEqual([
    { kind: "del", old: 40, new: null, text: "gone" },
    { kind: "note", old: null, new: null, text: "\\ No newline at end of file" },
  ]);
});

it("keeps text as text, whatever it looks like", () => {
  const [hunk] = parsePatch("@@ -1 +1 @@\n-<script>alert(1)</script>\n+@@ -9 +9 @@ not a header\n");
  expect(hunk.lines.map((l) => [l.kind, l.text])).toEqual([["del", "<script>alert(1)</script>"], ["add", "@@ -9 +9 @@ not a header"]]);
  expect(parsePatch("")).toEqual([]);
  expect(parsePatch("stray\n")[0].lines).toEqual([{ kind: "note", old: null, new: null, text: "stray" }]);
});

it("counts the files and lines of every group, and shortens paths to their group's folder", () => {
  const file = (path: string, additions: number, deletions: number) => ({
    path, status: "modified", additions, deletions, binary: false, truncated: false, patch: null,
  });
  const group = (paths: string[], files: ReturnType<typeof file>[], omitted = 0) => ({
    kind: "workflow", label: "dns", repository: null, fromCommit: "a", toCommit: "b", fromVersion: null, toVersion: null, paths, files, omitted,
  });
  expect(diffTotals([group(["g"], [file("g/guest.yaml", 2, 2)]), group(["w"], [file("w/a", 1, 1), file("w/b", 3, 0)], 2)]))
    .toEqual({ files: 5, additions: 6, deletions: 3 });
  expect(shortPath("modules/ansible/dns/roles/node/x.yml", ["workflows/dns", "modules/ansible/dns", "modules"])).toBe("roles/node/x.yml");
  expect(shortPath("elsewhere/x.yml", ["modules"])).toBe("elsewhere/x.yml");
  expect(patchLines("a\nb\n")).toBe(2);
  expect(patchLines(null)).toBe(0);
  expect(versionRange("1.5", "1.6")).toBe("1.5 → 1.6");
  expect(versionRange(null, "1.6")).toBe("1.6");
});
