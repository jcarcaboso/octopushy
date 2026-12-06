import { generators } from "../../lib/deploy";
import type { FieldIssue } from "../SchemaForm";
import { generatorLabels, type SecretState } from "./form";

export function FieldErrors({ issues }: { issues: FieldIssue[] }) {
  return (
    <>
      {issues.map((issue, i) => (
        <span key={i} className="field__error" role="alert">
          {issue.message}
        </span>
      ))}
    </>
  );
}

export function SecretField({ secret, state, required, hint, keys, storeKey, issues, onChange }: {
  secret: string;
  state: SecretState;
  required: boolean;
  hint: { generate?: string; label?: string; help?: string };
  keys: string[];
  storeKey: string;
  issues: FieldIssue[];
  onChange: (next: SecretState) => void;
}) {
  const id = `secret-${secret}`;
  const listId = `${id}-keys`;
  return (
    <fieldset className="field">
      <legend>
        <span className="mono">{hint.label ?? secret}</span> {required ? <span className="muted small">required</span> : <span className="muted small">optional</span>}
      </legend>
      {hint.help ? <span className="field__hint">{hint.help}</span> : null}
      <div className="radio-row">
        {hint.generate ? (
          <label className="radio">
            <input type="radio" name={id} checked={state.mode === "generate"} onChange={() => onChange({ ...state, mode: "generate" })} />
            <span>
              Generate {generatorLabels[hint.generate] ?? hint.generate}, stored as <span className="mono">{storeKey}</span>
            </span>
          </label>
        ) : null}
        <label className="radio">
          <input type="radio" name={id} checked={state.mode === "store"} onChange={() => onChange({ ...state, mode: "store" })} />
          <span>Use a key already in the store</span>
        </label>
        {!required ? (
          <label className="radio">
            <input type="radio" name={id} checked={state.mode === "none"} onChange={() => onChange({ ...state, mode: "none" })} />
            <span>Leave it out</span>
          </label>
        ) : null}
      </div>
      {state.mode === "store" ? (
        <div className="field">
          <label htmlFor={`${id}-store`}>Store key</label>
          <input id={`${id}-store`} className="mono" list={listId} value={state.store} onChange={(e) => onChange({ ...state, store: e.target.value })}
            aria-invalid={issues.length > 0} />
          <datalist id={listId}>
            {keys.map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
        </div>
      ) : null}
      {state.mode === "generate" && hint.generate === generators.agentEnrollmentToken ? (
        <div className="form__row">
          <div className="field">
            <label htmlFor={`${id}-name`}>Agent name</label>
            <input id={`${id}-name`} className="mono" value={state.agentName} onChange={(e) => onChange({ ...state, agentName: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor={`${id}-labels`}>Labels</label>
            <input id={`${id}-labels`} className="mono" value={state.labels} onChange={(e) => onChange({ ...state, labels: e.target.value })} />
            <span className="field__hint">The agent gets exactly these: they say which work it may take. Comma-separated.</span>
          </div>
        </div>
      ) : null}
      <FieldErrors issues={issues} />
    </fieldset>
  );
}
