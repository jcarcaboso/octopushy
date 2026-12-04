import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Play, Save } from "lucide-react";
import { useState, type FormEvent } from "react";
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
  destinationStates,
  failureIsLatest,
  failureMessage,
  nasSetupUrl,
  parseSchedule,
  runFailure,
  scheduleFailure,
  schedulePoll,
  successIsStale,
  timeZones,
  toCron,
  weekdays,
  type BackupSchedule,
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

function Destination({ schedule }: { schedule: BackupSchedule }) {
  const { destination } = schedule;
  const state = destinationStates[destination.state] ?? { label: destination.state, tone: "warning" as const };
  return (
    <span className="stack stack--tiny">
      <span>
        <span className="mono">{destination.label ?? destination.directory}</span> <Badge tone={state.tone}>{state.label}</Badge>
      </span>
      {destination.label ? <span className="muted small mono">{destination.directory}</span> : null}
    </span>
  );
}

/** Why the destination cannot take a backup now, and where to look. */
function DestinationProblem({ schedule }: { schedule: BackupSchedule }) {
  const { destination } = schedule;
  if (destination.state === "available") return null;
  const setup = <a href={nasSetupUrl} target="_blank" rel="noreferrer">the NAS backups setup</a>;
  const what =
    destination.state === "missing" ? (
      <>The NAS share is not mounted, or not bound into the container. See {setup}.</>
    ) : destination.state === "not-writable" ? (
      <>The server may not create a file in this directory, or it is mounted read-only. See {setup}.</>
    ) : (
      <>The directory could not be read, or did not answer within five seconds, as a share that is down may not.</>
    );
  return (
    <Callout kind="danger" title="Backups cannot be written to the destination">
      <p>{what}</p>
      {destination.detail ? <p className="mono small">{destination.detail}</p> : null}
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
            Octopushy takes a backup by itself and writes it to a directory the host mounts, such as a NAS share. The file is the
            same as a download and restores the same way. Only this installation's own oldest files are deleted.
          </p>
          <DestinationProblem schedule={data} />
          <Health schedule={data} />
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
              { term: "Keeps", value: `The newest ${data.keep}` },
              { term: "Secrets", value: data.includeSecrets ? "Included" : "Left out" },
              { term: "Passphrase", value: data.passphraseSet ? "Set" : <Badge tone="warning">Not set</Badge> },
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
          {saved && !editing ? <Callout kind="success" title="The schedule was saved." /> : null}
          {editing ? (
            <ScheduleForm
              schedule={data}
              onSaved={(next) => {
                client.setQueryData(keys.backupSchedule, next);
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
              {schedule.destination.state === "available" ? "No backups from this installation yet." : "The directory cannot be read."}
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
          {plural(schedule.otherFiles, "other backup file")} in this folder {schedule.otherFiles === 1 ? "belongs" : "belong"} to other
          installations, or {schedule.otherFiles === 1 ? "was" : "were"} put there by hand. Octopushy never deletes them.
        </p>
      ) : null}
    </div>
  );
}

type Kind = Frequency["kind"];

function ScheduleForm({ schedule, onSaved, onCancel }: {
  schedule: BackupSchedule;
  onSaved: (schedule: BackupSchedule) => void;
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

  // An empty passphrase keeps the stored one; a schedule that is on needs one stored or given.
  const changing = passphrase.length > 0 || repeat.length > 0;
  const passphraseShort = changing && passphrase.length < minPassphrase && (touched || passphrase.length > 0);
  const passphraseMissing = enabled && !schedule.passphraseSet && !changing;
  const mismatch = changing && repeat !== passphrase && (touched || repeat.length > 0);
  const keepNumber = Number(keep);
  const keepInvalid = !Number.isInteger(keepNumber) || keepNumber < 1 || keepNumber > 365;
  const cron = toCron(frequency);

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
    if (!password || keepInvalid || !cron || !passphraseOk || passphraseMissing) return;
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
          },
        }),
      );
      onSaved(next);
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
      <SecretsSwitch id="schedule-secrets" checked={includeSecrets} onChange={setIncludeSecrets} counts={summary.data} />
      <div className="field">
        <label htmlFor="schedule-keep">Keep</label>
        <input
          id="schedule-keep"
          type="number"
          min={1}
          max={365}
          value={keep}
          onChange={(event) => setKeep(event.target.value)}
          aria-invalid={keepInvalid ? true : undefined}
          aria-describedby="schedule-keep-hint"
        />
        <div id="schedule-keep-hint" className={keepInvalid ? "field__error" : "field__hint"}>
          From 1 to 365. After each backup, this installation's oldest backups beyond this number are deleted.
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
