import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { Link } from "react-router";
import { copyable, useReveal, type Credential } from "../../lib/credentials";
import { paths } from "../../lib/paths";
import { useViewPrefs } from "../../lib/viewPrefs";
import { StateMark } from "../StateMark";
import { useCopyCredential } from "./useCopyCredential";

interface Props {
  credentials: readonly Credential[];
  /** The list's accessible name, such as "Credentials of fleet". */
  label: string;
  /**
   * Whose credentials these are: the thing's resource address. A list given another owner starts afresh, so a value
   * revealed for one thing is never shown for the next (a credential the two share included).
   */
  owner: string;
}

/**
 * Credentials as rows: the label, the value concealed, Copy (reveals and copies in one step) and Show (reveals in
 * place). A key that is referenced and not set says Not set, with Set; a revoked one says so. Advanced adds the key.
 */
export function CredentialList({ owner, ...props }: Props) {
  return <Credentials key={owner} {...props} />;
}

function Credentials({ credentials, label }: Omit<Props, "owner">) {
  const reveal = useReveal();
  const { copy, copied } = useCopyCredential(reveal);
  const { advanced } = useViewPrefs();

  return (
    <>
      <ul className="creds" aria-label={label}>
        {credentials.map((c) => {
          const value = reveal.valueOf(c);
          const shown = c.secret ? value !== undefined : true;
          const done = copied?.key === c.key ? copied : null;
          return (
            <li key={c.key} className="cred">
              <div className="cred__main">
                <div className="cred__label">{c.label}</div>
                {advanced ? <div className="cred__key mono">{c.key}</div> : null}
              </div>
              {c.missing ? (
                <>
                  <StateMark status="not-set" />
                  <span className="cred__ctl">
                    <Link className="button button--small" to={paths.credentialPeek(c.key)} aria-label={`Set ${c.label} in the Vault`}>
                      Set
                    </Link>
                  </span>
                </>
              ) : c.revoked ? (
                <>
                  <StateMark status="revoked" variant="quiet" />
                  <span className="cred__ctl" />
                </>
              ) : (
                <>
                  <span className={shown && value !== null ? "cred__val mono" : "cred__val cred__val--dots"}>
                    {shown && value !== null && value !== undefined ? value.split("\n")[0] : "••••••••••"}
                  </span>
                  <span className="cred__ctl">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={done ? (done.ok ? `Copied ${c.label}` : `Could not copy ${c.label}`) : `Copy ${c.label}`}
                      title={done ? (done.ok ? "Copied" : "Copy failed") : "Copy"}
                      disabled={!copyable(c) || reveal.revealing(c)}
                      onClick={(event) => void copy(c, event.currentTarget)}
                    >
                      {done?.ok ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                    </button>
                    {c.secret ? (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`${value !== undefined ? "Hide" : "Show"} ${c.label}`}
                        aria-pressed={value !== undefined}
                        title={value !== undefined ? "Hide" : "Show"}
                        disabled={reveal.revealing(c)}
                        onClick={() => (value !== undefined ? reveal.hide(c) : void reveal.reveal(c))}
                      >
                        {value !== undefined ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                      </button>
                    ) : null}
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <span className="visually-hidden" aria-live="polite">
        {copied ? (copied.ok ? "Copied to the clipboard" : "Could not copy") : ""}
      </span>
      {reveal.failed ? (
        <p className="cred__error" role="alert">
          The value could not be revealed.
        </p>
      ) : null}
    </>
  );
}
