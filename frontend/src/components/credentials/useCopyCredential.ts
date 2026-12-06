import { useEffect, useState } from "react";
import { copyText } from "../../lib/clipboard";
import { copyable, type Credential, type Reveal } from "../../lib/credentials";

export type CopyState = { key: string; ok: boolean } | null;

/**
 * Copy in one step: reveals the secret if it is not yet, then puts it on the clipboard. Says so for two seconds. Copy
 * shows nothing: a value it had to reveal is dropped again at once, and one already shown stays shown.
 */
export function useCopyCredential(reveal: Reveal) {
  const [copied, setCopied] = useState<CopyState>(null);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 2_000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async (c: Credential, button: HTMLElement) => {
    if (!copyable(c)) return;
    const held = reveal.valueOf(c) !== undefined;
    const value = await reveal.reveal(c);
    if (!held) reveal.hide(c);
    if (value === undefined || value === null) {
      setCopied({ key: c.key, ok: false });
      return;
    }
    setCopied({ key: c.key, ok: await copyText(value, button) });
  };

  return { copy, copied };
}
