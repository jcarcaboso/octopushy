#!/usr/bin/env bash
# Builds the built-in service logos (docs/service-icons.md): the standard-colour SVG of every icon in
# selfh.st/icons at one commit, unchanged, in one archive the backend embeds.
#
#   scripts/builtin-icons.sh <commit>         fetch that commit of selfhst/icons and rewrite the archive
#   scripts/builtin-icons.sh --from <dir>     the same from a checkout that is already on disk
#
# Entries are sorted and carry one fixed date, so the same commit gives the same archive on one machine (another
# zlib may pack the same pictures into other bytes). A file that is not XML with an svg root, has a DTD, or could
# run script or load from elsewhere is left out and named.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/backend/src/Octopushy.Server/Icons/builtin-icons.zip"
upstream="https://github.com/selfhst/icons"

usage() { sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
[ $# -ge 1 ] || usage

work=""
trap '[ -z "$work" ] || rm -rf "$work"' EXIT

if [ "$1" = "--from" ]; then
  [ $# -eq 2 ] || usage
  src="$(cd "$2" && pwd)"
else
  [ $# -eq 1 ] || usage
  work="$(mktemp -d)"
  src="$work/icons"
  git init --quiet "$src"
  git -C "$src" remote add origin "$upstream"
  git -C "$src" sparse-checkout set --no-cone '/svg/*' '/index.json' '/LICENSE'
  git -C "$src" fetch --quiet --depth 1 --filter=blob:none origin "$1"
  git -C "$src" checkout --quiet FETCH_HEAD
fi

commit="$(git -C "$src" rev-parse HEAD)"
date="$(git -C "$src" log -1 --format=%cs)"

# -I: the checkout is someone else's files; nothing in it may be imported.
python3 -I - "$src" "$out" "$upstream" "$commit" "$date" <<'PY'
import json, re, sys, zipfile
from pathlib import Path
from xml.etree import ElementTree

src, out, upstream, commit, date = sys.argv[1:]
src = Path(src)
name_ok = re.compile(r"^[a-z0-9][a-z0-9._-]{0,123}$")
max_bytes = 256 * 1024


def refused(data: bytes) -> str | None:
    """Why this file is left out; None when it is a plain picture."""
    if len(data) == 0 or len(data) > max_bytes:
        return "empty or over 256 KiB"
    if b"<!DOCTYPE" in data or b"<!ENTITY" in data:
        return "has a DTD"
    try:
        tree = ElementTree.fromstring(data)
    except ElementTree.ParseError:
        return "is not XML"
    if tree.tag.rsplit("}", 1)[-1] != "svg":
        return "has no svg root"
    for element in tree.iter():
        tag = element.tag.rsplit("}", 1)[-1].lower() if isinstance(element.tag, str) else ""
        if tag in ("script", "foreignobject", "iframe", "object", "embed"):
            return f"has a <{tag}>"
        for key, value in element.attrib.items():
            attribute = key.rsplit("}", 1)[-1].lower()
            if attribute.startswith("on"):
                return f"has an {attribute} handler"
            if attribute in ("href", "src") and not value.strip().startswith(("#", "data:image/")):
                return "loads from elsewhere"
            if "javascript:" in value.lower():
                return "has a javascript: address"
    return None


index = json.loads((src / "index.json").read_text(encoding="utf-8"))
kept, left_out = [], []
for entry in sorted(index, key=lambda e: e["Reference"]):
    reference = entry["Reference"]
    if entry.get("SVG") != "Yes":
        continue
    path = src / "svg" / f"{reference}.svg"
    if not name_ok.match(reference) or path.is_symlink() or not path.is_file():
        left_out.append((reference, "has no file or a name the icons directory would not take"))
        continue
    data = path.read_bytes()
    why = refused(data)
    if why:
        left_out.append((reference, why))
    else:
        kept.append((f"{reference}.svg", data))

notice = f"""The built-in service logos of Octopushy.

Source:   selfh.st/icons, {upstream}
Commit:   {commit} ({date})
Licence:  Creative Commons Attribution 4.0 International (CC BY 4.0), in LICENSE.
          https://creativecommons.org/licenses/by/4.0/
Changes:  none to any picture. This is a selection: the standard-colour SVG of each icon that has one,
          {len(kept)} files. The light and dark variants and the PNG, WebP, AVIF and ICO formats are left out.

The logos are trademarks of their owners and are shown only to name the software a service runs.
Built by scripts/builtin-icons.sh.
"""

stamp = (2026, 1, 1, 0, 0, 0)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    def add(name: str, data: bytes) -> None:
        info = zipfile.ZipInfo(name, stamp)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        archive.writestr(info, data, compresslevel=9)

    add("LICENSE", (src / "LICENSE").read_bytes())
    add("NOTICE", notice.encode("utf-8"))
    for name, data in kept:
        add(name, data)

print(f"{len(kept)} icons from {commit} ({date}), {Path(out).stat().st_size // 1024} KiB: {out}")
for reference, why in left_out:
    print(f"left out: {reference} {why}")
PY
