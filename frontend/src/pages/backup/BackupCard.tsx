import { Download } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, toApiError } from "../../api/client";
import { useBackupSummary } from "../../api/queries";
import type { components } from "../../api/schema";
import { Callout } from "../../components/Callout";
import { Card } from "../../components/Card";
import { ErrorMessage } from "../../components/States";
import { statusStyle } from "../../components/status";
import { attachmentName, backupFailure, minPassphrase } from "../../lib/backup";
import { operationLabel, plural } from "../../lib/format";

export type UnsettledRun = components["schemas"]["UnsettledRun"];

/** Runs not settled when a backup is taken or was taken: none of them is in it. */
export function UnsettledRuns({ runs, links = true }: { runs: UnsettledRun[]; links?: boolean }) {
  return (
    <ul className="stack stack--tiny">
      {runs.map((run) => (
        <li key={run.id}>
          {links ? <Link to={`/runs/${run.id}`}>Run #{run.number}</Link> : <>Run #{run.number}</>}
          {" · "}
          {operationLabel(run.operation)}
          {run.resource ? <> of <span className="mono">{run.resource}</span></> : null}
          {" · "}
          {statusStyle(run.status).label}
        </li>
      ))}
    </ul>
  );
}

export type BackupSummary = components["schemas"]["BackupSummaryDto"];

/** Whether a backup holds secrets, and what leaving them out means, with the installation's counts once known. */
export function SecretsSwitch({ id, checked, onChange, counts }: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  counts: BackupSummary | undefined;
}) {
  return (
    <div className="field">
      <label className="checkbox">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          aria-describedby={`${id}-hint`}
        />
        <span>Include secrets</span>
      </label>
      <div id={`${id}-hint`} className="field__hint">
        {checked ? (
          <>Secret values and <code>system/</code> keys are in the file, so a restored installation reaches its agents and guests as before.</>
        ) : (
          <>
            Leaves out the values of {counts ? plural(counts.secretEntries, "secret entry", "secret entries") : "every secret entry"} and{" "}
            {counts ? plural(counts.systemKeys, "system/ key") : "every system/ key"}. After a restore,{" "}
            {counts ? plural(counts.agents, "agent") : "every agent"} must enroll again, the Git credential and the webhook must be
            entered again, and the machines Octopushy created cannot be reached over SSH until their next provision run gives them
            a new key. Plain variables and OpenTofu state are still in the file.
          </>
        )}
      </div>
    </div>
  );
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // The download has its own copy once it started; a moment later the URL can go.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function BackupCard() {
  const summary = useBackupSummary();
  const [includeSecrets, setIncludeSecrets] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const tooShort = passphrase.length < minPassphrase && (touched || passphrase.length > 0);
  const mismatch = repeat !== passphrase && (touched || repeat.length > 0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (passphrase.length < minPassphrase || passphrase !== repeat || !password) return;
    setPending(true);
    setFailure(null);
    setSaved(null);
    try {
      const { data, error, response } = await api.POST("/api/system/backup", {
        body: { password, passphrase, includeSecrets },
        parseAs: "blob",
      });
      if (!response.ok || !data) throw toApiError(response, error);
      const name = attachmentName(response.headers.get("Content-Disposition"));
      save(data as unknown as Blob, name);
      setSaved(name);
      setPassword("");
      setPassphrase("");
      setRepeat("");
      setTouched(false);
    } catch (thrown) {
      setFailure(backupFailure(thrown));
      setPassword("");
    } finally {
      setPending(false);
    }
  }

  const counts = summary.data;
  const unsettled = counts?.unsettledRuns ?? [];

  return (
    <Card title="Backup" id="backup">
      <div className="stack">
        <p>
          Download an encrypted file of what cannot be rebuilt from Git or the infrastructure: operators, the variable store,
          OpenTofu state, keys, agents and settings. Runs and their logs are not in it. It restores into a new installation only,
          from its setup page.
        </p>
        <ErrorMessage error={summary.error} />
        {unsettled.length > 0 ? (
          <Callout kind="warning" title={`${plural(unsettled.length, "run is", "runs are")} not settled`}>
            <p>A backup keeps no runs. The outcome of these will not be in it.</p>
            <UnsettledRuns runs={unsettled} />
          </Callout>
        ) : null}
        <form className="form" onSubmit={(event) => void submit(event)} noValidate>
          <SecretsSwitch id="backup-secrets" checked={includeSecrets} onChange={setIncludeSecrets} counts={counts} />
          <div className="field">
            <label htmlFor="backup-passphrase">Passphrase</label>
            <input
              id="backup-passphrase"
              type="password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              autoComplete="new-password"
              aria-describedby="backup-passphrase-hint"
              aria-invalid={tooShort ? true : undefined}
            />
            <div id="backup-passphrase-hint" className={tooShort ? "field__error" : "field__hint"}>
              At least {minPassphrase} characters{passphrase.length > 0 ? ` (${passphrase.length} so far)` : ""}. Nobody can open the
              file without it, Octopushy included, and it cannot be recovered. Keep it apart from the file.
            </div>
          </div>
          <div className="field">
            <label htmlFor="backup-repeat">Repeat the passphrase</label>
            <input
              id="backup-repeat"
              type="password"
              value={repeat}
              onChange={(event) => setRepeat(event.target.value)}
              autoComplete="new-password"
              aria-invalid={mismatch ? true : undefined}
              aria-describedby={mismatch ? "backup-repeat-error" : undefined}
            />
            {mismatch ? (
              <div id="backup-repeat-error" className="field__error">
                The passphrases differ.
              </div>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="backup-password">Your password</label>
            <input
              id="backup-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              aria-describedby="backup-password-hint"
            />
            <div id="backup-password-hint" className="field__hint">
              A backup holds every secret, so it needs your password again. Each one is told as a notification.
            </div>
          </div>
          {failure ? <Callout kind="danger" title={failure} alert /> : null}
          {saved ? (
            <Callout kind="success" title="The backup was downloaded">
              Saved as <span className="mono">{saved}</span>. Keep the passphrase somewhere other than the file.
            </Callout>
          ) : null}
          <div className="button-row">
            <button type="submit" className="button button--primary" disabled={pending || !password}>
              <Download size={15} aria-hidden="true" />
              {pending ? "Preparing the backup…" : "Download backup"}
            </button>
          </div>
        </form>
      </div>
    </Card>
  );
}
