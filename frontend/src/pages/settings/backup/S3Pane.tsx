import { Cloud, Pencil, Save } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { api, unwrap } from "../../../api/client";
import { StateMark } from "../../../components/StateMark";
import { Callout } from "../../../components/Callout";
import {
  bucketSaved,
  endpointProblem,
  isPlainHttp,
  pinProblem,
  s3Form,
  s3Update,
  scheduleBody,
  scheduleFailure,
  type BackupSchedule,
  type S3Form,
} from "../../../lib/backupSchedule";
import type { PasswordAsk } from "./PasswordDialog";
import { DestinationProblem, Files, InsecureWarning, PruneWarning, StateBadge } from "./parts";

/** The S3 bucket: its form when none is saved or it is being edited, else its connection and, in use, its files. */
export function S3Pane({ schedule, inUse, ask, onSaved, sendHere, notes }: {
  schedule: BackupSchedule;
  inUse: boolean;
  ask: (ask: PasswordAsk) => void;
  /** The schedule as saved after a change of the bucket's settings. */
  onSaved: (next: BackupSchedule) => void;
  sendHere: ReactNode;
  /** What the last save here said. */
  notes: ReactNode;
}) {
  const saved = bucketSaved(schedule);
  const [editing, setEditing] = useState(false);
  const open = editing || !saved;
  const reporting = inUse && schedule.destination.kind === "s3";

  return (
    <>
      <div className="backup-pane__head">
        <Cloud size={20} aria-hidden="true" />
        <h2>S3 bucket</h2>
        {reporting ? <StateBadge schedule={schedule} /> : saved ? null : <StateMark status="unchecked" label="Not set up" />}
        <div className="button-row">
          {saved && !open ? (
            <button type="button" className="button button--small" onClick={() => setEditing(true)}>
              <Pencil size={13} aria-hidden="true" />
              Edit connection
            </button>
          ) : null}
          {saved && !inUse ? sendHere : null}
        </div>
      </div>
      {open ? (
        <BucketForm
          schedule={schedule}
          ask={ask}
          onSaved={(next) => {
            setEditing(false);
            onSaved(next);
          }}
          onCancel={saved ? () => setEditing(false) : null}
        />
      ) : (
        <>
          {notes}
          {reporting ? <DestinationProblem schedule={schedule} /> : null}
          {schedule.s3.insecure ? <InsecureWarning /> : null}
          <Connection s3={schedule.s3} />
          {reporting ? <PruneWarning schedule={schedule} /> : null}
          {reporting ? <Files schedule={schedule} /> : null}
        </>
      )}
    </>
  );
}

function Connection({ s3 }: { s3: BackupSchedule["s3"] }) {
  const items: [string, ReactNode][] = [
    ["Endpoint", s3.endpoint],
    ["Bucket and prefix", `${s3.bucket ?? ""}/${s3.prefix}`],
    ["Region", s3.region],
    ["Access key ID", s3.accessKeyId],
    ["Secret key", s3.secretKeySet ? "stored" : <StateMark status="not-set" />],
    ["Certificate", s3.certificateSha256 ? <span title={s3.certificateSha256}>pinned {s3.certificateSha256.slice(0, 11)}…</span> : "checked by its chain"],
    ["Old backups", s3.deleteOld ? "deleted beyond the number kept" : "left to lifecycle rules"],
  ];
  return (
    <dl className="backup-conn">
      {items.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function BucketForm({ schedule, ask, onSaved, onCancel }: {
  schedule: BackupSchedule;
  ask: (ask: PasswordAsk) => void;
  onSaved: (next: BackupSchedule) => void;
  /** Null when there is nothing saved to go back to. */
  onCancel: (() => void) | null;
}) {
  const [s3, setS3] = useState<S3Form>(() => s3Form(schedule.s3));
  const [secretKey, setSecretKey] = useState("");
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const setField = <K extends keyof S3Form>(key: K, value: S3Form[K]) => setS3((current) => ({ ...current, [key]: value }));
  const [pinOpen, setPinOpen] = useState(Boolean(schedule.s3.certificateSha256));

  const endpointError = endpointProblem(s3.endpoint);
  const bucketMissing = !s3.bucket.trim();
  const accessKeyMissing = !s3.accessKeyId.trim();
  const secretMissing = !schedule.s3.secretKeySet && !secretKey;
  const pinError = pinProblem(s3.certificateSha256, s3.endpoint);
  const invalid = Boolean(endpointError || bucketMissing || accessKeyMissing || secretMissing || pinError);
  const first = !bucketSaved(schedule);

  function save(send: boolean) {
    setTouched(true);
    if (invalid) {
      if (pinError) setPinOpen(true);
      return;
    }
    setFailure(null);
    ask({
      title: send ? "Save the bucket and send backups there" : "Save the bucket",
      confirmLabel: "Save",
      run: async (password) => {
        const next = await unwrap(
          api.PUT("/api/system/backup/schedule", {
            body: scheduleBody(schedule, password, { s3: s3Update(s3, secretKey), ...(send ? { destinationKind: "s3" } : {}) }),
          }),
        );
        onSaved(next);
      },
      failure: scheduleFailure,
      onFailure: setFailure,
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    save(first);
  }

  const show = (error: boolean | string | null) => touched && Boolean(error);
  return (
    <form className="form" onSubmit={submit} noValidate aria-label="S3 bucket">
      {first ? <p className="muted">Any store that speaks the S3 API: MinIO, Garage, Ceph or a cloud provider.</p> : null}
      <div className="backup-grid">
        <div className="field">
          <label htmlFor="s3-endpoint">Endpoint URL</label>
          <input
            id="s3-endpoint"
            className="mono"
            value={s3.endpoint}
            placeholder="https://s3.example.com"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("endpoint", event.target.value)}
            aria-invalid={show(endpointError) ? true : undefined}
            aria-describedby="s3-endpoint-hint"
          />
          <div id="s3-endpoint-hint" className={show(endpointError) ? "field__error" : "field__hint"}>
            {show(endpointError) ? endpointError : "No path: the bucket and prefix are set below."}
          </div>
        </div>
        <div className="field">
          <label htmlFor="s3-region">Region</label>
          <input
            id="s3-region"
            className="mono"
            value={s3.region}
            placeholder="us-east-1"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("region", event.target.value)}
            aria-describedby="s3-region-hint"
          />
          <div id="s3-region-hint" className="field__hint">
            Garage wants its own, often <code>garage</code>.
          </div>
        </div>
      </div>
      {isPlainHttp(s3.endpoint) ? (
        <Callout kind="warning" title="Plain http is not encrypted on the network">
          <p>The backups are still encrypted and the secret key is never sent. Use https unless the store is on a network you trust.</p>
        </Callout>
      ) : null}
      <div className="backup-grid">
        <div className="field">
          <label htmlFor="s3-bucket">Bucket</label>
          <input
            id="s3-bucket"
            className="mono"
            value={s3.bucket}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("bucket", event.target.value)}
            aria-invalid={show(bucketMissing) ? true : undefined}
            aria-describedby="s3-bucket-hint"
          />
          <div id="s3-bucket-hint" className={show(bucketMissing) ? "field__error" : "field__hint"}>
            {show(bucketMissing) ? "Give the bucket's name." : "It must exist already: Octopushy never creates it."}
          </div>
        </div>
        <div className="field">
          <label htmlFor="s3-prefix">
            Prefix <span className="muted">(optional)</span>
          </label>
          <input
            id="s3-prefix"
            className="mono"
            value={s3.prefix}
            placeholder="octopushy/"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("prefix", event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="s3-access-key">Access key ID</label>
          <input
            id="s3-access-key"
            className="mono"
            value={s3.accessKeyId}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("accessKeyId", event.target.value)}
            aria-invalid={show(accessKeyMissing) ? true : undefined}
            aria-describedby={show(accessKeyMissing) ? "s3-access-key-error" : undefined}
          />
          {show(accessKeyMissing) ? (
            <div id="s3-access-key-error" className="field__error">
              Give the access key ID.
            </div>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="s3-secret-key">Secret access key</label>
          <input
            id="s3-secret-key"
            type="password"
            value={secretKey}
            placeholder={schedule.s3.secretKeySet ? "Stored. Leave empty to keep it" : undefined}
            onChange={(event) => setSecretKey(event.target.value)}
            autoComplete="new-password"
            aria-invalid={show(secretMissing) ? true : undefined}
            aria-describedby="s3-secret-key-hint"
          />
          <div id="s3-secret-key-hint" className={show(secretMissing) ? "field__error" : "field__hint"}>
            {show(secretMissing)
              ? "Give the secret key: none is stored yet."
              : schedule.s3.secretKeySet
                ? "A secret key is stored."
                : "It cannot be read back once saved."}
          </div>
        </div>
      </div>
      <div className="backup-grid">
        <div className="field">
          <label className="checkbox">
            <input
              type="checkbox"
              role="switch"
              checked={s3.pathStyle}
              onChange={(event) => setField("pathStyle", event.target.checked)}
              aria-describedby="s3-path-style-hint"
            />
            <span>Bucket in the path</span>
          </label>
          <div id="s3-path-style-hint" className="field__hint backup-switch-hint">
            MinIO and Garage need it.
          </div>
        </div>
        <div className="field">
          <label className="checkbox">
            <input
              type="checkbox"
              role="switch"
              checked={s3.deleteOld}
              onChange={(event) => setField("deleteOld", event.target.checked)}
              aria-describedby="s3-delete-old-hint"
            />
            <span>Delete old backups</span>
          </label>
          <div id="s3-delete-old-hint" className="field__hint backup-switch-hint">
            {s3.deleteOld ? "Beyond the number the plan keeps." : "Left to the bucket's lifecycle rules: set one that expires them."}
          </div>
        </div>
      </div>
      <details className="backup-more" open={pinOpen} onToggle={(event) => setPinOpen(event.currentTarget.open)}>
        <summary>Self-signed certificate</summary>
        <div className="field">
          <label htmlFor="s3-pin">
            Certificate SHA-256 <span className="muted">(optional)</span>
          </label>
          <input
            id="s3-pin"
            className="mono"
            value={s3.certificateSha256}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("certificateSha256", event.target.value)}
            aria-invalid={pinError ? true : undefined}
            aria-describedby="s3-pin-hint"
          />
          <div id="s3-pin-hint" className={pinError ? "field__error" : "field__hint"}>
            {pinError ?? "Empty checks the certificate's chain. A failed backup shows the SHA-256 to paste here."}
          </div>
        </div>
      </details>
      {failure ? <Callout kind="danger" title={failure} alert /> : null}
      <div className="button-row">
        <button type="submit" className="button button--primary">
          <Save size={15} aria-hidden="true" />
          {first ? "Save and send backups here" : "Save"}
        </button>
        {first ? (
          <button type="button" className="button" onClick={() => save(false)}>
            Save only
          </button>
        ) : null}
        {onCancel ? (
          <button type="button" className="button" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}
