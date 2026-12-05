import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Callout } from "../../../components/Callout";
import { Dialog } from "../../../components/Dialog";
import { passwordRefused } from "../../../lib/backupSchedule";

/** What a password prompt does once the password is typed. */
export interface PasswordAsk {
  title: string;
  confirmLabel: string;
  note?: ReactNode;
  /** Does the work with the password. Throws what the server refused. */
  run: (password: string) => Promise<void>;
  /** The words for a refusal. */
  failure: (error: unknown) => string;
  /** A refusal that is not about the password, such as a setting the server would not take: shown where it can be fixed. */
  onFailure: (message: string) => void;
}

/**
 * Asks for the operator's own password at the moment of saving. A wrong password or too many attempts keep it open with the
 * field cleared; any other refusal closes it and goes back to where it came from.
 */
export function PasswordDialog({ ask, onClose }: { ask: PasswordAsk | null; onClose: () => void }) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const [shown, setShown] = useState(ask);
  if (ask !== shown) {
    // A new prompt starts empty.
    setShown(ask);
    setPassword("");
    setRefused(null);
    setMissing(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ask || pending) return;
    if (!password) {
      setMissing(true);
      return;
    }
    setPending(true);
    setRefused(null);
    try {
      await ask.run(password);
      onClose();
    } catch (error) {
      if (passwordRefused(error)) {
        setRefused(ask.failure(error));
        setPassword("");
      } else {
        onClose();
        ask.onFailure(ask.failure(error));
      }
    } finally {
      setPending(false);
    }
  }

  const invalid = missing && !password;
  return (
    <Dialog
      open={ask !== null}
      onClose={() => !pending && onClose()}
      title={ask?.title ?? ""}
      size="small"
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={pending}>
            Cancel
          </button>
          <button type="submit" form={`${id}-form`} className="button button--primary" disabled={pending}>
            {pending ? "Working…" : ask?.confirmLabel}
          </button>
        </>
      }
    >
      <form id={`${id}-form`} className="form" onSubmit={(event) => void submit(event)} noValidate>
        {ask?.note ? <p className="muted small">{ask.note}</p> : null}
        <div className="field">
          <label htmlFor={`${id}-password`}>Your password</label>
          <input
            id={`${id}-password`}
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={invalid || refused ? true : undefined}
            aria-describedby={invalid ? `${id}-error` : undefined}
            data-autofocus
          />
          {invalid ? (
            <div id={`${id}-error`} className="field__error">
              Type your password.
            </div>
          ) : null}
        </div>
        {refused ? <Callout kind="danger" title={refused} alert /> : null}
      </form>
    </Dialog>
  );
}
