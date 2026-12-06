import { Check, Copy, KeyRound } from "lucide-react";
import { copyable, useReveal, type Credential } from "../../lib/credentials";
import { Menu, MenuItem } from "../Menu";
import { useCopyCredential } from "./useCopyCredential";

/**
 * The key on a row. With exactly one credential that can be copied, a press reveals and copies it; with more, it opens
 * the short list, each item copying its own, so what lands on the clipboard is never a guess. Without any, an empty
 * space of the same width keeps the row's controls aligned.
 */
export function KeyControl({ credentials, name }: { credentials: readonly Credential[]; name: string }) {
  const reveal = useReveal();
  const { copy, copied } = useCopyCredential(reveal);
  const usable = credentials.filter(copyable);
  const live = (
    <span className="visually-hidden" aria-live="polite">
      {copied ? (copied.ok ? "Copied to the clipboard" : "Could not copy") : ""}
    </span>
  );

  if (usable.length === 0) return <span className="ctl-gap" aria-hidden="true" />;
  if (usable.length === 1) {
    const [only] = usable;
    const label = copied ? (copied.ok ? `Copied the ${only.label.toLowerCase()} of ${name}` : "Could not copy") : `Copy the ${only.label.toLowerCase()} of ${name}`;
    return (
      <>
        <button
          type="button"
          className="icon-button"
          aria-label={label}
          title={label}
          disabled={reveal.revealing(only)}
          onClick={(event) => void copy(only, event.currentTarget)}
        >
          {copied?.ok ? <Check size={16} aria-hidden="true" /> : <KeyRound size={16} aria-hidden="true" />}
        </button>
        {live}
      </>
    );
  }
  return (
    <>
      <Menu label={`Credentials of ${name}`} trigger={copied?.ok ? <Check size={16} aria-hidden="true" /> : <KeyRound size={16} aria-hidden="true" />} heading={name}>
        {usable.map((c) => (
          <MenuItem key={c.key} icon={<Copy size={15} aria-hidden="true" />} onSelect={(event) => void copy(c, event.currentTarget)}>
            Copy {c.label.toLowerCase()}
          </MenuItem>
        ))}
      </Menu>
      {live}
    </>
  );
}
