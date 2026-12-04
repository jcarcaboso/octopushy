import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Play, Save } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { api, unwrap } from "../../api/client";
import { keys, useBackupSchedule, useBackupSummary } from "../../api/queries";
import { Badge } from "../../components/Badge";
import { Callout } from "../../components/Callout";
import { Card } from "../../components/Card";
import { KeyValue } from "../../components/KeyValue";
import { RelativeTime } from "../../components/RelativeTime";
import { ErrorMessage, Spinner } from "../../components/States";
import { EmptyRow, Table } from "../../components/Table";
import { minPassphrase } from "../../lib/backup";
import {
  browserTimeZone,
  describeSchedule,
  destinationKinds,
  destinationStates,
  endpointHost,
  endpointProblem,
  failureIsLatest,
  failureMessage,
  isPlainHttp,
  nasSetupUrl,
  parseSchedule,
  pinProblem,
  runFailure,
  scheduleFailure,
  schedulePoll,
  successIsStale,
  timeZones,
  toCron,
  weekdays,
  type BackupSchedule,
  type DestinationKind,
  type Frequency,
} from "../../lib/backupSchedule";
import { formatBytes, plural } from "../../lib/format";
import { formatAbsolute } from "../../lib/time";
import { SecretsSwitch } from "./BackupCard";

function When({ value }: { value: string | null }) {
  if (!value) return <span className="muted">—</span>;
  return (
    <>
      <RelativeTime value={value} /> <span className="muted small">({formatAbsolute(value)})</span>
    </>
  );
}

const isS3 = (schedule: BackupSchedule) => schedule.destination.kind === "s3";

function Destination({ schedule }: { schedule: BackupSchedule }) {
  const { destination } = schedule;
  const state = destinationStates[destination.state] ?? { label: destination.state, tone: "warning" as const };
  const path = destination.directory ?? destination.location;
  return (
    <span className="stack stack--tiny">
      <span>
        <span className="mono">{isS3(schedule) ? destination.location : (destination.label ?? path)}</span>{" "}
        <Badge tone={state.tone}>{state.label}</Badge>
      </span>
      {isS3(schedule) ? (
        <span className="muted small">
          {destinationKinds.s3} at <span className="mono">{endpointHost(destination.endpoint ?? "")}</span>
        </span>
      ) : (
        <span className="muted small">
          {destinationKinds.directory}
          {destination.label ? <> <span className="mono">{path}</span></> : null}
        </span>
      )}
      {destination.state === "available" && destination.detail ? <span className="muted small">{destination.detail}</span> : null}
    </span>
  );
}

/** Why the destination cannot take a backup now, and where to look. */
function DestinationProblem({ schedule }: { schedule: BackupSchedule }) {
  const { destination } = schedule;
  if (destination.state === "available") return null;
  const setup = <a href={nasSetupUrl} target="_blank" rel="noreferrer">the NAS backups setup</a>;
  let what: ReactNode;
  if (isS3(schedule))
    what =
      destination.state === "missing" ? (
        <>The endpoint says the bucket does not exist. Octopushy never creates it: create it, or check its name.</>
      ) : (
        <>
          The bucket could not be listed. The credentials were refused, no secret key is stored, the endpoint cannot be reached, or
          it did not answer within five seconds.
        </>
      );
  else if (destination.state === "missing") what = <>The NAS share is not mounted, or not bound into the container. See {setup}.</>;
  else if (destination.state === "not-writable")
    what = <>The server may not create a file in this directory, or it is mounted read-only. See {setup}.</>;
  else what = <>The directory could not be read, or did not answer within five seconds, as a share that is down may not.</>;
  return (
    <Callout kind="danger" title="Backups cannot be written to the destination">
      <p>{what}</p>
      {destination.detail ? <p className="mono small">{destination.detail}</p> : null}
    </Callout>
  );
}

/** A bucket reached over plain http: the backups are encrypted, the requests are not. */
function InsecureWarning({ schedule }: { schedule: BackupSchedule }) {
  if (schedule.destinationKind !== "s3" || !schedule.s3.insecure) return null;
  return (
    <Callout kind="warning" title="The S3 endpoint uses plain http">
      <p>
        Requests to the bucket are not encrypted on the network. The backups are still encrypted and the secret key is never sent,
        but anyone on the path sees the file names and can replay a request for a few minutes. Use https unless the store is on a
        network you trust.
      </p>
    </Callout>
  );
}

/** Old backups the last run could not delete. The backup itself was taken. */
function PruneWarning({ schedule }: { schedule: BackupSchedule }) {
  const warning = schedule.lastRun.pruneWarning;
  if (!warning) return null;
  return (
    <Callout kind="warning" title="Some old backups were not deleted">
      <p>The last backup was taken, but the destination refused to delete older ones, as one does without permission to delete.</p>
      <p className="small">{warning}</p>
    </Callout>
  );
}

function Health({ schedule }: { schedule: BackupSchedule }) {
  const { lastRun } = schedule;
  const stale = successIsStale(schedule);
  if (!stale && lastRun.consecutiveFailures === 0) return null;
  const title =
    lastRun.consecutiveFailures > 0
      ? `The last ${plural(lastRun.consecutiveFailures, "backup has", "backups have")} failed`
      : "No recent backup";
  return (
    <Callout kind="warning" title={title}>
      <p>
        {lastRun.successAt ? (
          <>
            The last backup that succeeded was taken <RelativeTime value={lastRun.successAt} />.
          </>
        ) : (
          "No scheduled backup has succeeded yet."
        )}
      </p>
    </Callout>
  );
}

export function ScheduleCard() {
  const client = useQueryClient();
  const schedule = useBackupSchedule(schedulePoll.everyMs);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [checkWrites, setCheckWrites] = useState(false);
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  async function runNow() {
    setStarting(true);
    setRunError(null);
    setStarted(false);
    try {
      await unwrap(api.POST("/api/system/backup/schedule/run"));
      setStarted(true);
      await client.invalidateQueries({ queryKey: keys.backupSchedule });
    } catch (error) {
      setRunError(runFailure(error));
    } finally {
      setStarting(false);
    }
  }

  const data = schedule.data;
  const running = data?.running ?? false;
  return (
    <Card
      title="Scheduled backups"
      id="scheduled-backups"
      meta={data ? <Badge tone={data.enabled ? "success" : "neutral"}>{data.enabled ? "On" : "Off"}</Badge> : null}
      actions={
        data ? (
          <button type="button" className="button button--small" disabled={running || starting} onClick={() => void runNow()}>
            <Play size={14} aria-hidden="true" />
            Back up now
          </button>
        ) : null
      }
    >
      <ErrorMessage error={schedule.error} />
      {!data ? (
        schedule.isPending ? <Spinner /> : null
      ) : (
        <div className="stack">
          <p>
            Octopushy takes a backup by itself and writes it to a directory the host mounts, such as a NAS share, or to an
            S3-compatible bucket. The file is the same as a download and restores the same way. Only this installation's own oldest
            files are deleted.
          </p>
          <DestinationProblem schedule={data} />
          <Health schedule={data} />
          <InsecureWarning schedule={data} />
          <PruneWarning schedule={data} />
          {running ? (
            <p className="muted" role="status">
              <Spinner label="Writing" /> A backup is being written.
            </p>
          ) : null}
          {started && !running ? <Callout kind="success" title="The backup finished. Its result is below." /> : null}
          {runError ? <Callout kind="danger" title={runError} alert /> : null}
          <KeyValue
            columns={2}
            items={[
              { term: "Destination", value: <Destination schedule={data} /> },
              { term: "Free space", value: data.destination.freeBytes === null ? "—" : formatBytes(data.destination.freeBytes) },
              { term: "Schedule", value: data.enabled ? describeSchedule(data.schedule, data.timezone) : "Off" },
              { term: "Next backup", value: data.enabled ? <When value={data.nextRunAt} /> : "—" },
              {
                term: "Last success",
                value: data.lastRun.successAt ? (
                  <span className="stack stack--tiny">
                    <When value={data.lastRun.successAt} />
                    {data.lastRun.successFile ? <span className="mono small">{data.lastRun.successFile}</span> : null}
                  </span>
                ) : (
                  <span className="muted">None yet</span>
                ),
              },
              ...(failureIsLatest(data.lastRun)
                ? [
                    {
                      term: "Last failure",
                      value: (
                        <span className="stack stack--tiny">
                          <When value={data.lastRun.failureAt} />
                          <span>{failureMessage(data.lastRun.failureCode)}</span>
                          {data.lastRun.failureDetail ? <span className="mono small">{data.lastRun.failureDetail}</span> : null}
                        </span>
                      ),
                    },
                  ]
                : []),
              {
                term: "Keeps",
                value:
                  isS3(data) && !data.s3.deleteOld ? "All. The bucket's lifecycle rules delete old backups." : `The newest ${data.keep}`,
              },
              { term: "Secrets", value: data.includeSecrets ? "Included" : "Left out" },
              { term: "Passphrase", value: data.passphraseSet ? "Set" : <Badge tone="warning">Not set</Badge> },
              ...(isS3(data)
                ? [
                    { term: "Secret key", value: data.s3.secretKeySet ? "Set" : <Badge tone="warning">Not set</Badge> },
                    {
                      term: "Certificate",
                      value: data.s3.certificateSha256 ? (
                        <span className="mono small">{data.s3.certificateSha256}</span>
                      ) : (
                        "Checked by its chain"
                      ),
                    },
                  ]
                : []),
              {
                term: "Changed",
                value: data.changedAt ? (
                  <>
                    <RelativeTime value={data.changedAt} /> by {data.changedBy}
                  </>
                ) : (
                  <span className="muted">Never saved</span>
                ),
              },
            ]}
          />
          <Files schedule={data} />
          {saved && !editing ? (
            <Callout kind="success" title="The schedule was saved.">
              {checkWrites ? (
                <p>Looking at the bucket only lists it, so a key that may not write shows on the first backup. Use Back up now to check.</p>
              ) : null}
            </Callout>
          ) : null}
          {editing ? (
            <ScheduleForm
              schedule={data}
              onSaved={(next, destinationChanged) => {
                client.setQueryData(keys.backupSchedule, next);
                setCheckWrites(destinationChanged && next.destinationKind === "s3");
                setEditing(false);
                setSaved(true);
              }}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <div className="button-row">
              <button
                type="button"
                className="button"
                onClick={() => {
                  setSaved(false);
                  setEditing(true);
                }}
              >
                <Pencil size={15} aria-hidden="true" />
                Change the schedule
              </button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function Files({ schedule }: { schedule: BackupSchedule }) {
  return (
    <div className="stack stack--small">
      <h3>Files</h3>
      <Table label="Scheduled backup files">
        <thead>
          <tr>
            <th>Name</th>
            <th>Size</th>
            <th>Written</th>
          </tr>
        </thead>
        <tbody>
          {schedule.files.length === 0 ? (
            <EmptyRow colSpan={3}>
              {schedule.destination.state === "available"
                ? "No backups from this installation yet."
                : isS3(schedule)
                  ? "The bucket cannot be listed."
                  : "The directory cannot be read."}
            </EmptyRow>
          ) : null}
          {schedule.files.map((file) => (
            <tr key={file.name}>
              <td className="mono">{file.name}</td>
              <td>{formatBytes(file.size)}</td>
              <td>
                <RelativeTime value={file.modifiedAt} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {schedule.otherFiles > 0 ? (
        <p className="muted small">
          {plural(schedule.otherFiles, "other backup file")} {isS3(schedule) ? "under this prefix" : "in this folder"} {schedule.otherFiles === 1 ? "belongs" : "belong"} to other
          installations, or {schedule.otherFiles === 1 ? "was" : "were"} put there by hand. Octopushy never deletes them.
        </p>
      ) : null}
    </div>
  );
}

type Kind = Frequency["kind"];

/** The S3 settings as the form holds them: text where the API has null. */
interface S3Form {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
  accessKeyId: string;
  certificateSha256: string;
  deleteOld: boolean;
}

function s3Form(s3: BackupSchedule["s3"]): S3Form {
  return {
    endpoint: s3.endpoint ?? "",
    region: s3.region,
    bucket: s3.bucket ?? "",
    prefix: s3.prefix,
    pathStyle: s3.pathStyle,
    accessKeyId: s3.accessKeyId ?? "",
    certificateSha256: s3.certificateSha256 ?? "",
    deleteOld: s3.deleteOld,
  };
}

function ScheduleForm({ schedule, onSaved, onCancel }: {
  schedule: BackupSchedule;
  /** The schedule as saved, and whether where backups go changed. */
  onSaved: (schedule: BackupSchedule, destinationChanged: boolean) => void;
  onCancel: () => void;
}) {
  const summary = useBackupSummary();
  const here = browserTimeZone();
  const [enabled, setEnabled] = useState(schedule.enabled);
  const [frequency, setFrequency] = useState<Frequency>(() => parseSchedule(schedule.schedule));
  // Before anything is saved, the browser's zone is the likelier wish than UTC.
  const [timezone, setTimezone] = useState(schedule.changedAt ? schedule.timezone : here);
  const [includeSecrets, setIncludeSecrets] = useState(schedule.includeSecrets);
  const [keep, setKeep] = useState(String(schedule.keep));
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [zones] = useState(timeZones);
  const [destination, setDestination] = useState<DestinationKind>(schedule.destinationKind === "s3" ? "s3" : "directory");
  const [savedS3] = useState(() => s3Form(schedule.s3));
  const [s3, setS3] = useState(savedS3);
  const [secretKey, setSecretKey] = useState("");
  const setField = <K extends keyof S3Form>(key: K, value: S3Form[K]) => setS3((current) => ({ ...current, [key]: value }));

  // An empty passphrase keeps the stored one; a schedule that is on needs one stored or given.
  const changing = passphrase.length > 0 || repeat.length > 0;
  const passphraseShort = changing && passphrase.length < minPassphrase && (touched || passphrase.length > 0);
  const passphraseMissing = enabled && !schedule.passphraseSet && !changing;
  const mismatch = changing && repeat !== passphrase && (touched || repeat.length > 0);
  const keepNumber = Number(keep);
  const keepInvalid = !Number.isInteger(keepNumber) || keepNumber < 1 || keepNumber > 365;
  const cron = toCron(frequency);

  // The S3 settings are sent only when changed: given, they replace all of them, and an empty secret key keeps the stored one.
  const toS3 = destination === "s3";
  const s3Changed = secretKey !== "" || (Object.keys(savedS3) as (keyof S3Form)[]).some((key) => s3[key] !== savedS3[key]);
  const endpointError = toS3 ? endpointProblem(s3.endpoint) : null;
  const bucketMissing = toS3 && !s3.bucket.trim();
  const accessKeyMissing = toS3 && !s3.accessKeyId.trim();
  const secretMissing = toS3 && !schedule.s3.secretKeySet && !secretKey;
  const pinError = toS3 ? pinProblem(s3.certificateSha256, s3.endpoint) : null;
  const s3Invalid = Boolean(endpointError || bucketMissing || accessKeyMissing || secretMissing || pinError);
  const keepIgnored = toS3 && !s3.deleteOld;

  function choose(kind: Kind) {
    const time = frequency.kind === "custom" ? "03:00" : frequency.time;
    if (kind === "daily") setFrequency({ kind, time });
    else if (kind === "weekly") setFrequency({ kind, day: frequency.kind === "weekly" ? frequency.day : 0, time });
    else setFrequency({ kind, cron });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    const passphraseOk = !changing || (passphrase.length >= minPassphrase && passphrase === repeat);
    if (!password || keepInvalid || !cron || !passphraseOk || passphraseMissing || s3Invalid) return;
    const sendS3 = toS3 && s3Changed;
    setPending(true);
    setFailure(null);
    try {
      const next = await unwrap(
        api.PUT("/api/system/backup/schedule", {
          body: {
            enabled,
            schedule: cron,
            timezone: timezone.trim() || "UTC",
            includeSecrets,
            keep: keepNumber,
            password,
            // Left out, the stored passphrase stays.
            ...(passphrase ? { passphrase } : {}),
            destinationKind: destination,
            ...(sendS3
              ? {
                  s3: {
                    endpoint: s3.endpoint.trim(),
                    region: s3.region.trim() || null,
                    bucket: s3.bucket.trim(),
                    prefix: s3.prefix.trim(),
                    pathStyle: s3.pathStyle,
                    accessKeyId: s3.accessKeyId.trim(),
                    secretKey: secretKey || null,
                    certificateSha256: s3.certificateSha256.trim() || null,
                    deleteOld: s3.deleteOld,
                  },
                }
              : {}),
          },
        }),
      );
      onSaved(next, destination !== schedule.destinationKind || sendS3);
    } catch (error) {
      setFailure(scheduleFailure(error));
      setPassword("");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="form" onSubmit={(event) => void submit(event)} noValidate aria-label="Backup schedule">
      <h3>Change the schedule</h3>
      <label className="checkbox">
        <input type="checkbox" role="switch" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        <span>Take backups on this schedule</span>
      </label>
      <div className="form__row">
        <div className="field">
          <label htmlFor="schedule-kind">How often</label>
          <select id="schedule-kind" value={frequency.kind} onChange={(event) => choose(event.target.value as Kind)}>
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
            <option value="custom">Custom (cron)</option>
          </select>
        </div>
        {frequency.kind === "weekly" ? (
          <div className="field">
            <label htmlFor="schedule-day">Day</label>
            <select
              id="schedule-day"
              value={frequency.day}
              onChange={(event) => setFrequency({ ...frequency, day: Number(event.target.value) })}
            >
              {weekdays.map((name, index) => (
                <option key={name} value={index}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {frequency.kind !== "custom" ? (
          <div className="field">
            <label htmlFor="schedule-time">At</label>
            <input
              id="schedule-time"
              type="time"
              value={frequency.time}
              required
              onChange={(event) => event.target.value && setFrequency({ ...frequency, time: event.target.value })}
            />
          </div>
        ) : (
          <div className="field">
            <label htmlFor="schedule-cron">Cron</label>
            <input
              id="schedule-cron"
              className="mono"
              value={frequency.cron}
              spellCheck={false}
              onChange={(event) => setFrequency({ kind: "custom", cron: event.target.value })}
              aria-describedby="schedule-cron-hint"
            />
            <div id="schedule-cron-hint" className="field__hint">
              Five fields: minute, hour, day of month, month, day of week. At most once an hour, such as{" "}
              <code>0 */6 * * *</code>.
            </div>
          </div>
        )}
      </div>
      <div className="field">
        <label htmlFor="schedule-timezone">Time zone</label>
        <input
          id="schedule-timezone"
          list="schedule-timezones"
          value={timezone}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setTimezone(event.target.value)}
          aria-describedby="schedule-timezone-hint"
        />
        <datalist id="schedule-timezones">
          {zones.map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        <div id="schedule-timezone-hint" className="field__hint">
          An IANA name, such as Europe/Madrid.{" "}
          {timezone !== here ? (
            <button type="button" className="link-button" onClick={() => setTimezone(here)}>
              Use this browser's zone, {here}
            </button>
          ) : (
            "This browser's zone."
          )}
        </div>
      </div>
      <fieldset className="field">
        <legend>Destination</legend>
        <div className="radio-row radio-row--inline">
          {(["directory", "s3"] as const).map((kind) => (
            <label className="radio" key={kind}>
              <input type="radio" name="schedule-destination" value={kind} checked={destination === kind} onChange={() => setDestination(kind)} />
              <span>{destinationKinds[kind]}</span>
            </label>
          ))}
        </div>
        {destination === "directory" ? (
          <div className="field__hint">
            Backups are written to{" "}
            {schedule.destination.directory ? <span className="mono">{schedule.destination.directory}</span> : "the directory the host mounts"}.
            It is set when Octopushy is deployed. See{" "}
            <a href={nasSetupUrl} target="_blank" rel="noreferrer">
              the NAS backups setup
            </a>
            .
          </div>
        ) : (
          <div className="field__hint">Any store that speaks the S3 API, such as MinIO, Garage, Ceph or a cloud provider.</div>
        )}
      </fieldset>
      {toS3 ? (
        <S3Fields
          s3={s3}
          setField={setField}
          secretKey={secretKey}
          setSecretKey={setSecretKey}
          secretKeySet={schedule.s3.secretKeySet}
          errors={{
            endpoint: touched ? endpointError : null,
            bucket: touched && bucketMissing,
            accessKey: touched && accessKeyMissing,
            secret: touched && secretMissing,
            pin: touched ? pinError : null,
          }}
        />
      ) : null}
      <SecretsSwitch id="schedule-secrets" checked={includeSecrets} onChange={setIncludeSecrets} counts={summary.data} />
      <div className="field">
        <label htmlFor="schedule-keep">Keep</label>
        <input
          id="schedule-keep"
          type="number"
          min={1}
          max={365}
          value={keep}
          disabled={keepIgnored}
          onChange={(event) => setKeep(event.target.value)}
          aria-invalid={keepInvalid ? true : undefined}
          aria-describedby="schedule-keep-hint"
        />
        <div id="schedule-keep-hint" className={keepInvalid ? "field__error" : "field__hint"}>
          {keepIgnored
            ? "Old backups are not deleted, so this has no effect. The bucket's lifecycle rules delete them."
            : "From 1 to 365. After each backup, this installation's oldest backups beyond this number are deleted."}
        </div>
      </div>
      <div className="field">
        <label htmlFor="schedule-passphrase">{schedule.passphraseSet ? "New passphrase" : "Passphrase"}</label>
        <input
          id="schedule-passphrase"
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          autoComplete="new-password"
          aria-describedby="schedule-passphrase-hint"
          aria-invalid={passphraseShort || (touched && passphraseMissing) ? true : undefined}
        />
        <div id="schedule-passphrase-hint" className={passphraseShort || (touched && passphraseMissing) ? "field__error" : "field__hint"}>
          {schedule.passphraseSet ? "A passphrase is stored. Leave this empty to keep it. " : ""}
          {touched && passphraseMissing ? "Set a passphrase to turn the schedule on. " : ""}
          At least {minPassphrase} characters{passphrase.length > 0 ? ` (${passphrase.length} so far)` : ""}. It cannot be read back:
          keep a copy apart from the server and the share, as a restore needs it.
        </div>
      </div>
      <div className="field">
        <label htmlFor="schedule-repeat">Repeat the passphrase</label>
        <input
          id="schedule-repeat"
          type="password"
          value={repeat}
          onChange={(event) => setRepeat(event.target.value)}
          autoComplete="new-password"
          aria-invalid={mismatch ? true : undefined}
          aria-describedby={mismatch ? "schedule-repeat-error" : undefined}
        />
        {mismatch ? (
          <div id="schedule-repeat-error" className="field__error">
            The passphrases differ.
          </div>
        ) : null}
      </div>
      <div className="field">
        <label htmlFor="schedule-password">Your password</label>
        <input
          id="schedule-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          aria-invalid={touched && !password ? true : undefined}
          aria-describedby="schedule-password-hint"
        />
        <div id="schedule-password-hint" className={touched && !password ? "field__error" : "field__hint"}>
          {touched && !password ? "Type your password to save the schedule." : "Saving the schedule always needs your password."}
        </div>
      </div>
      {failure ? <Callout kind="danger" title={failure} alert /> : null}
      <div className="button-row">
        <button type="submit" className="button button--primary" disabled={pending}>
          <Save size={15} aria-hidden="true" />
          {pending ? "Saving…" : "Save the schedule"}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={pending}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function S3Fields({ s3, setField, secretKey, setSecretKey, secretKeySet, errors }: {
  s3: S3Form;
  setField: <K extends keyof S3Form>(key: K, value: S3Form[K]) => void;
  secretKey: string;
  setSecretKey: (value: string) => void;
  secretKeySet: boolean;
  errors: { endpoint: string | null; bucket: boolean; accessKey: boolean; secret: boolean; pin: string | null };
}) {
  const insecure = isPlainHttp(s3.endpoint);
  return (
    <>
      <div className="form__row">
        <div className="field">
          <label htmlFor="schedule-s3-endpoint">Endpoint URL</label>
          <input
            id="schedule-s3-endpoint"
            className="mono"
            value={s3.endpoint}
            placeholder="https://s3.example.com"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("endpoint", event.target.value)}
            aria-invalid={errors.endpoint ? true : undefined}
            aria-describedby="schedule-s3-endpoint-hint"
          />
          <div id="schedule-s3-endpoint-hint" className={errors.endpoint ? "field__error" : "field__hint"}>
            {errors.endpoint ?? "No path: the bucket and prefix are set on their own."}
          </div>
        </div>
        <div className="field">
          <label htmlFor="schedule-s3-region">Region</label>
          <input
            id="schedule-s3-region"
            className="mono"
            value={s3.region}
            placeholder="us-east-1"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("region", event.target.value)}
            aria-describedby="schedule-s3-region-hint"
          />
          <div id="schedule-s3-region-hint" className="field__hint">
            What requests are signed for. MinIO takes any; Garage wants its own, often <code>garage</code>.
          </div>
        </div>
      </div>
      {insecure ? (
        <Callout kind="warning" title="Plain http is not encrypted on the network">
          <p>The backups are still encrypted and the secret key is never sent. Use https unless the store is on a network you trust.</p>
        </Callout>
      ) : null}
      <div className="form__row">
        <div className="field">
          <label htmlFor="schedule-s3-bucket">Bucket</label>
          <input
            id="schedule-s3-bucket"
            className="mono"
            value={s3.bucket}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("bucket", event.target.value)}
            aria-invalid={errors.bucket ? true : undefined}
            aria-describedby="schedule-s3-bucket-hint"
          />
          <div id="schedule-s3-bucket-hint" className={errors.bucket ? "field__error" : "field__hint"}>
            {errors.bucket ? "Give the bucket's name." : "Octopushy never creates it."}
          </div>
        </div>
        <div className="field">
          <label htmlFor="schedule-s3-prefix">
            Prefix <span className="muted">(optional)</span>
          </label>
          <input
            id="schedule-s3-prefix"
            className="mono"
            value={s3.prefix}
            placeholder="octopushy/"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("prefix", event.target.value)}
            aria-describedby="schedule-s3-prefix-hint"
          />
          <div id="schedule-s3-prefix-hint" className="field__hint">
            What every file name starts with. Empty puts backups at the top of the bucket.
          </div>
        </div>
      </div>
      <div className="field">
        <label className="checkbox">
          <input
            type="checkbox"
            role="switch"
            checked={s3.pathStyle}
            onChange={(event) => setField("pathStyle", event.target.checked)}
            aria-describedby="schedule-s3-path-style-hint"
          />
          <span>Bucket in the path (path style)</span>
        </label>
        <div id="schedule-s3-path-style-hint" className="field__hint">
          MinIO and Garage need it. Off puts the bucket in the host name, as some cloud providers want.
        </div>
      </div>
      <div className="form__row">
        <div className="field">
          <label htmlFor="schedule-s3-access-key">Access key ID</label>
          <input
            id="schedule-s3-access-key"
            className="mono"
            value={s3.accessKeyId}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setField("accessKeyId", event.target.value)}
            aria-invalid={errors.accessKey ? true : undefined}
            aria-describedby={errors.accessKey ? "schedule-s3-access-key-error" : undefined}
          />
          {errors.accessKey ? (
            <div id="schedule-s3-access-key-error" className="field__error">
              Give the access key ID.
            </div>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="schedule-s3-secret-key">Secret access key</label>
          <input
            id="schedule-s3-secret-key"
            type="password"
            value={secretKey}
            onChange={(event) => setSecretKey(event.target.value)}
            autoComplete="new-password"
            aria-invalid={errors.secret ? true : undefined}
            aria-describedby="schedule-s3-secret-key-hint"
          />
          <div id="schedule-s3-secret-key-hint" className={errors.secret ? "field__error" : "field__hint"}>
            {errors.secret
              ? "Give the secret key: none is stored yet."
              : secretKeySet
                ? "A secret key is stored. Leave this empty to keep it."
                : "It cannot be read back once saved."}
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor="schedule-s3-pin">
          Certificate SHA-256 <span className="muted">(optional)</span>
        </label>
        <input
          id="schedule-s3-pin"
          className="mono"
          value={s3.certificateSha256}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setField("certificateSha256", event.target.value)}
          aria-invalid={errors.pin ? true : undefined}
          aria-describedby="schedule-s3-pin-hint"
        />
        <div id="schedule-s3-pin-hint" className={errors.pin ? "field__error" : "field__hint"}>
          {errors.pin ??
            "For a store with a certificate it made itself, as a NAS often has. Leave empty to check the certificate's chain. A failed backup shows the SHA-256 to check and paste here; colons are fine."}
        </div>
      </div>
      <div className="field">
        <label className="checkbox">
          <input
            type="checkbox"
            role="switch"
            checked={s3.deleteOld}
            onChange={(event) => setField("deleteOld", event.target.checked)}
            aria-describedby="schedule-s3-delete-old-hint"
          />
          <span>Delete old backups</span>
        </label>
        <div id="schedule-s3-delete-old-hint" className="field__hint">
          {s3.deleteOld
            ? "Deletes this installation's oldest backups beyond the number to keep. A bucket with Object Lock keeps their versions."
            : "Old backups are left to the bucket's lifecycle rules. Set a rule that expires them."}
        </div>
      </div>
    </>
  );
}
