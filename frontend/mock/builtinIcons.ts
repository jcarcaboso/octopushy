// The built-in service logos, read from the archive the backend embeds (docs/service-icons.md), so the mock shows the
// real ones. A checkout without the archive, or one that cannot be read, has none.
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const archive = new URL("../../backend/src/Octopushy.Server/Icons/builtin-icons.zip", import.meta.url);

/** Each `<name>.svg` of a zip archive and how to read it, from its central directory. */
function entriesOf(zip: Buffer): Map<string, () => Buffer> {
  const entries = new Map<string, () => Buffer>();
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) return entries;
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0 && zip.readUInt32LE(at) === 0x02014b50; left--) {
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if (/^[a-z0-9][a-z0-9._-]*\.svg$/.test(name)) {
      entries.set(name, () => {
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        const bytes = zip.subarray(start, start + packed);
        return method === 8 ? inflateRawSync(bytes) : bytes;
      });
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

function read(): Map<string, () => Buffer> {
  try {
    return entriesOf(readFileSync(archive));
  } catch {
    return new Map();
  }
}

const entries = read();
const keyOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const byKey = new Map<string, string | null>();
for (const name of entries.keys()) {
  const key = keyOf(name.slice(0, -4));
  byKey.set(key, byKey.has(key) ? null : name);
}

/** The file names, sorted. */
export const builtInNames = [...entries.keys()].sort();

export const builtInIcon = (name: string): Buffer | null => entries.get(name)?.() ?? null;

/** The server's rule: the logo named after the service, else the only one with the same letters and digits. */
export function builtInMatch(service: string): string | null {
  const exact = `${service.toLowerCase()}.svg`;
  return entries.has(exact) ? exact : (byKey.get(keyOf(service)) ?? null);
}
