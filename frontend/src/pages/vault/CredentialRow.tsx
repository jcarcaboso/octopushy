import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { useCopyCredential } from "../../components/credentials/useCopyCredential";
import { RelativeTime } from "../../components/RelativeTime";
import { StateMark } from "../../components/StateMark";
import { copyText } from "../../lib/clipboard";
import { copyable, useReveal, type Credential } from "../../lib/credentials";
import { envPairs } from "./env";

/** Says something to a screen reader once: a reveal, a copy. */
export type Say = (text: string) => void;

const DOTS = "••••••••••";

/** The state worth a word: not set, revoked, or a newer version waiting to be made active. */
export function CredentialState({ c, advanced }: { c: Credential; advanced: boolean }) {
  if (c.missing) return <StateMark status="not-set" />;
  if (c.revoked) return <StateMark status="revoked" />;
  const newer = c.entry?.newerVersion;
  if (newer) return <StateMark status="candidate" variant="quiet" label={advanced ? `v${newer} waiting` : "New version waiting"} />;
  return null;
}

/**
 * The keys of an env file, one row each with its own Copy and Show. Built only from a value already revealed; each
 * value stays concealed until its own Show, and all of it goes when the rows close.
 */
export function EnvRows({ values, of, say }: { values: { name: string; value: string }[]; of: string; say: Say }) {
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());
  const [copied, setCopied] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  async function copy(i: number, button: HTMLElement) {
    const ok = await copyText(values[i].value, button);
    say(ok ? `Copied ${values[i].name} of ${of} to the clipboard` : `Could not copy ${values[i].name}`);
    if (!ok) return;
    setCopied(i);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 2_000);
  }

  function toggle(i: number) {
    const next = new Set(shown);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    setShown(next);
    say(next.has(i) ? `Showing ${values[i].name}` : `${values[i].name} hidden`);
  }

  return (
    <ul className="venv" aria-label={`Keys of ${of}`}>
      {values.map((p, i) => (
        <li key={`${i}-${p.name}`} className="venv__row">
          <span className="venv__name mono">{p.name}</span>
          <span className={shown.has(i) ? "vrow__val mono" : "vrow__val vrow__val--dots"}>{shown.has(i) ? p.value || " " : DOTS}</span>
          <span className="vrow__ctl">
            <button type="button" className="button button--small vbtn" aria-label={`Copy ${p.name} of ${of}`} onClick={(e) => void copy(i, e.currentTarget)}>
              {copied === i ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              <span>{copied === i ? "Copied" : "Copy"}</span>
            </button>
            <button type="button" className="button button--small vbtn" aria-pressed={shown.has(i)} aria-label={`${shown.has(i) ? "Hide" : "Show"} ${p.name} of ${of}`} onClick={() => toggle(i)}>
              {shown.has(i) ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
              <span>{shown.has(i) ? "Hide" : "Show"}</span>
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}

interface Props {
  c: Credential;
  /** Who it is shown under, for the controls' names: "Db password of outline"; null under Not used. */
  owner: string | null;
  advanced: boolean;
  /** The row's id for `j`, `k` and returning focus. */
  rowKey: string;
  peekHref: string;
  current: boolean;
  onOpen: () => void;
  say: Say;
}

/** Leaves the controls of a row to themselves; the rest of the row opens its panel. */
const insideControl = (target: EventTarget | null, row: HTMLElement) => {
  const hit = target instanceof Element ? target.closest("a, button, input, select, textarea, label") : null;
  return hit !== null && hit !== row && row.contains(hit);
};

/**
 * A credential in the Vault: its label, its state when it is not fine, the value concealed, Copy (reveals and copies in
 * one step, showing nothing) and Show (reveals in place). A key not set has Set. The value lives in this row's state
 * alone: it goes when the row closes, a search hides it, or the page is left, and a value replaced since is concealed.
 */
export function CredentialRow({ c, owner, advanced, rowKey, peekHref, current, onOpen, say }: Props) {
  const reveal = useReveal();
  const { copy, copied } = useCopyCredential(reveal);
  const [open, setOpen] = useState(false);
  const value = reveal.valueOf(c);
  const shown = open && value !== undefined;
  const env = shown ? envPairs(value) : null;
  const multi = shown && !env && typeof value === "string" && value.includes("\n");
  const name = owner ? `${c.label} of ${owner}` : c.label;
  const done = copied?.key === c.key ? copied : null;

  async function onShow() {
    if (shown) {
      setOpen(false);
      reveal.hide(c);
      say(`${c.label} hidden`);
      return;
    }
    const got = await reveal.reveal(c);
    if (got === undefined) return;
    setOpen(true);
    const keys = envPairs(got);
    say(got === null ? `${c.label} has no usable version` : keys ? `Showing the ${keys.length} keys of ${c.label}` : `Showing ${c.label}`);
  }

  // A copy says so through the page's live region once it settles.
  useEffect(() => {
    if (copied) say(copied.ok ? `Copied ${name} to the clipboard` : `Could not copy ${name}`);
  }, [copied, name, say]);

  const click = (event: MouseEvent<HTMLDivElement>) => {
    if (!insideControl(event.target, event.currentTarget)) onOpen();
  };

  let val: ReactNode;
  if (c.missing || c.revoked) val = null;
  else if (!shown) val = <span className="vrow__val vrow__val--dots">{DOTS}</span>;
  else if (value === null) val = <span className="vrow__val vrow__val--none">No usable version</span>;
  else if (env) val = <span className="vrow__val vrow__val--note">{env.length === 1 ? "1 key" : `${env.length} keys`}</span>;
  else if (multi) val = <span className="vrow__val vrow__val--note">{value!.split("\n").length} lines</span>;
  else val = <span className="vrow__val mono">{value}</span>;

  return (
    <li className="vrow" data-selected={current || undefined}>
      <div className="vrow__line" onClick={click}>
        <div className="vrow__main">
          <Link
            to={peekHref}
            className="vrow__label"
            data-row-link={rowKey}
            aria-current={current || undefined}
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpen();
            }}
          >
            {c.label}
          </Link>
          {advanced ? <div className="vrow__key mono">{c.key}</div> : null}
        </div>
        <span className="vrow__state">
          <CredentialState c={c} advanced={advanced} />
        </span>
        {val ?? <span className="vrow__val" />}
        <span className="vrow__ctl">
          {c.missing ? (
            <Link className="button button--small vbtn vbtn--set" to={peekHref} aria-label={`Set ${name}`} onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpen();
            }}>
              Set
            </Link>
          ) : copyable(c) ? (
            <>
              <button
                type="button"
                className="button button--small vbtn"
                aria-label={done?.ok ? `Copied ${name}` : `Copy ${name}`}
                disabled={reveal.revealing(c)}
                onClick={(event) => void copy(c, event.currentTarget)}
              >
                {done?.ok ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                <span>{done ? (done.ok ? "Copied" : "Failed") : "Copy"}</span>
              </button>
              {c.secret ? (
                <button
                  type="button"
                  className="button button--small vbtn"
                  aria-label={`${shown ? "Hide" : "Show"} ${name}`}
                  aria-pressed={shown}
                  disabled={reveal.revealing(c)}
                  onClick={() => void onShow()}
                >
                  {shown ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                  <span>{shown ? "Hide" : "Show"}</span>
                </button>
              ) : null}
            </>
          ) : null}
        </span>
        <span className="vrow__age">
          {c.entry ? (
            <>
              <RelativeTime value={c.entry.updatedAt} />
              {advanced ? <span> · v{c.entry.version}</span> : null}
            </>
          ) : null}
        </span>
      </div>
      {env ? <EnvRows values={env} of={c.label} say={say} /> : null}
      {multi ? (
        <pre className="vrow__text mono" tabIndex={0} aria-label={`Value of ${name}`}>
          {value}
        </pre>
      ) : null}
      {reveal.failed ? (
        <p className="vrow__error" role="alert">
          The value could not be revealed.
        </p>
      ) : null}
    </li>
  );
}
