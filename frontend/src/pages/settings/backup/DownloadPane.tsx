import { Download } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, toApiError } from "../../../api/client";
import { Callout } from "../../../components/Callout";
import { ErrorMessage } from "../../../components/States";
import { attachmentName, backupFailure, minPassphrase } from "../../../lib/backup";
import { plural } from "../../../lib/format";
import { UnsettledRuns } from "../../backup/UnsettledRuns";
import type { PasswordAsk } from "./PasswordDialog";
import { SecretsSwitch, type BackupSummary } from "./parts";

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

/** This computer: an encrypted backup taken now and downloaded, with a passphrase of its own. */
export function DownloadPane({ counts, countsError, ask }: {
  counts: BackupSummary | undefined;
  countsError: unknown;
  ask: (ask: PasswordAsk) => void;
}) {
  const [includeSecrets, setIncludeSecrets] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const tooShort = passphrase.length < minPassphrase && (touched || passphrase.length > 0);
  const mismatch = repeat !== passphrase && (touched || repeat.length > 0);

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (passphrase.length < minPassphrase || passphrase !== repeat) return;
    setFailure(null);
    setSaved(null);
    ask({
      title: "Download a backup",
      confirmLabel: "Download",
      note: "A backup holds every secret, so it needs your password again. Each one is told as a notification.",
      run: async (password) => {
        const { data, error, response } = await api.POST("/api/system/backup", {
          body: { password, passphrase, includeSecrets },
          parseAs: "blob",
        });
        if (!response.ok || !data) throw toApiError(response, error);
        const name = attachmentName(response.headers.get("Content-Disposition"));
        save(data as unknown as Blob, name);
        setSaved(name);
        setPassphrase("");
        setRepeat("");
        setTouched(false);
      },
      failure: backupFailure,
      onFailure: setFailure,
    });
  }

  const unsettled = counts?.unsettledRuns ?? [];
  return (
    <>
      <div className="backup-pane__head">
        <Download size={20} aria-hidden="true" />
        <h2>This computer</h2>
      </div>
      <p className="muted backup-measure">
        An encrypted <span className="mono">.opyb</span> file, taken now, with a passphrase of its own. It restores into a new
        installation from its setup page. Runs and their logs are not in it.
      </p>
      <ErrorMessage error={countsError} />
      {unsettled.length > 0 ? (
        <Callout kind="warning" title={`${plural(unsettled.length, "run is", "runs are")} not settled`}>
          <p>A backup keeps no runs. The outcome of these will not be in it.</p>
          <UnsettledRuns runs={unsettled} />
        </Callout>
      ) : null}
      <form className="form backup-measure" onSubmit={submit} noValidate aria-label="Download a backup">
        <div className="backup-grid">
          <div className="field">
            <label htmlFor="download-passphrase">Passphrase</label>
            <input
              id="download-passphrase"
              type="password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              autoComplete="new-password"
              aria-describedby="download-passphrase-hint"
              aria-invalid={tooShort ? true : undefined}
            />
            <div id="download-passphrase-hint" className={tooShort ? "field__error" : "field__hint"}>
              At least {minPassphrase} characters{passphrase.length > 0 ? ` (${passphrase.length} so far)` : ""}. It cannot be
              recovered: keep it apart from the file.
            </div>
          </div>
          <div className="field">
            <label htmlFor="download-repeat">Repeat it</label>
            <input
              id="download-repeat"
              type="password"
              value={repeat}
              onChange={(event) => setRepeat(event.target.value)}
              autoComplete="new-password"
              aria-invalid={mismatch ? true : undefined}
              aria-describedby={mismatch ? "download-repeat-error" : undefined}
            />
            {mismatch ? (
              <div id="download-repeat-error" className="field__error">
                The passphrases differ.
              </div>
            ) : null}
          </div>
        </div>
        <SecretsSwitch id="download-secrets" checked={includeSecrets} onChange={setIncludeSecrets} counts={counts} />
        {failure ? <Callout kind="danger" title={failure} alert /> : null}
        {saved ? (
          <Callout kind="success" title="The backup was downloaded">
            Saved as <span className="mono">{saved}</span>.
          </Callout>
        ) : null}
        <div className="button-row">
          <button type="submit" className="button button--primary">
            <Download size={15} aria-hidden="true" />
            Download backup
          </button>
        </div>
      </form>
    </>
  );
}
