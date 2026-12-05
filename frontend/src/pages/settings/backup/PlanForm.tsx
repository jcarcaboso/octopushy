import { Save } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, unwrap } from "../../../api/client";
import { Callout } from "../../../components/Callout";
import { minPassphrase } from "../../../lib/backup";
import {
  browserTimeZone,
  keepIgnored,
  parseSchedule,
  scheduleBody,
  scheduleFailure,
  timeZones,
  toCron,
  weekdays,
  zoneToSave,
  type BackupSchedule,
  type Frequency,
} from "../../../lib/backupSchedule";
import type { PasswordAsk } from "./PasswordDialog";
import { SecretsSwitch, type BackupSummary } from "./parts";

type Kind = Frequency["kind"];

/** The plan's form: on or off, when, how many are kept, the passphrase and secrets. */
export function PlanForm({ schedule, counts, ask, onSaved, onCancel }: {
  schedule: BackupSchedule;
  counts: BackupSummary | undefined;
  ask: (ask: PasswordAsk) => void;
  onSaved: (next: BackupSchedule) => void;
  onCancel: () => void;
}) {
  const here = browserTimeZone();
  const [enabled, setEnabled] = useState(schedule.enabled);
  const [frequency, setFrequency] = useState<Frequency>(() => parseSchedule(schedule.schedule));
  // Before anything is saved, the browser's zone is the likelier wish than UTC.
  const [timezone, setTimezone] = useState(() => zoneToSave(schedule));
  const [includeSecrets, setIncludeSecrets] = useState(schedule.includeSecrets);
  const [keep, setKeep] = useState(String(schedule.keep));
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [zones] = useState(timeZones);

  // An empty passphrase keeps the stored one; a schedule that is on needs one stored or given.
  const changing = passphrase.length > 0 || repeat.length > 0;
  const passphraseShort = changing && passphrase.length < minPassphrase && (touched || passphrase.length > 0);
  const passphraseMissing = enabled && !schedule.passphraseSet && !changing;
  const mismatch = changing && repeat !== passphrase && (touched || repeat.length > 0);
  const keepNumber = Number(keep);
  const keepInvalid = !Number.isInteger(keepNumber) || keepNumber < 1 || keepNumber > 365;
  const ignored = keepIgnored(schedule);
  const cron = toCron(frequency);
  const passphraseError = passphraseShort || (touched && passphraseMissing);

  function choose(kind: Kind) {
    const time = frequency.kind === "custom" ? "03:00" : frequency.time;
    if (kind === "daily") setFrequency({ kind, time });
    else if (kind === "weekly") setFrequency({ kind, day: frequency.kind === "weekly" ? frequency.day : 0, time });
    else setFrequency({ kind, cron });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    const passphraseOk = !changing || (passphrase.length >= minPassphrase && passphrase === repeat);
    if (keepInvalid || !cron || !passphraseOk || passphraseMissing) return;
    setFailure(null);
    ask({
      title: "Save the plan",
      confirmLabel: "Save",
      run: async (password) => {
        const next = await unwrap(
          api.PUT("/api/system/backup/schedule", {
            body: scheduleBody(schedule, password, {
              enabled,
              schedule: cron,
              timezone: timezone.trim() || "UTC",
              includeSecrets,
              keep: keepNumber,
              passphrase,
            }),
          }),
        );
        onSaved(next);
      },
      failure: scheduleFailure,
      onFailure: setFailure,
    });
  }

  return (
    <form className="backup-plan__form form" onSubmit={submit} noValidate aria-label="The plan">
      <label className="checkbox">
        <input type="checkbox" role="switch" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        <span>Take backups on this schedule</span>
      </label>
      <div className="backup-grid backup-grid--4">
        <div className="field">
          <label htmlFor="plan-kind">How often</label>
          <select id="plan-kind" value={frequency.kind} onChange={(event) => choose(event.target.value as Kind)}>
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
            <option value="custom">Custom (cron)</option>
          </select>
        </div>
        {frequency.kind === "weekly" ? (
          <div className="field">
            <label htmlFor="plan-day">Day</label>
            <select id="plan-day" value={frequency.day} onChange={(event) => setFrequency({ ...frequency, day: Number(event.target.value) })}>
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
            <label htmlFor="plan-time">At</label>
            <input
              id="plan-time"
              type="time"
              value={frequency.time}
              required
              onChange={(event) => event.target.value && setFrequency({ ...frequency, time: event.target.value })}
            />
          </div>
        ) : (
          <div className="field">
            <label htmlFor="plan-cron">Cron</label>
            <input
              id="plan-cron"
              className="mono"
              value={frequency.cron}
              spellCheck={false}
              onChange={(event) => setFrequency({ kind: "custom", cron: event.target.value })}
              aria-describedby="plan-cron-hint"
            />
            <div id="plan-cron-hint" className="field__hint">
              Five fields, at most hourly, such as <code>0 */6 * * *</code>.
            </div>
          </div>
        )}
        <div className="field">
          <label htmlFor="plan-timezone">Time zone</label>
          <input
            id="plan-timezone"
            list="plan-timezones"
            value={timezone}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setTimezone(event.target.value)}
            aria-describedby="plan-timezone-hint"
          />
          <datalist id="plan-timezones">
            {zones.map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
          <div id="plan-timezone-hint" className="field__hint">
            {timezone !== here ? (
              <button type="button" className="link-button" onClick={() => setTimezone(here)}>
                Use {here}
              </button>
            ) : (
              "This browser's zone."
            )}
          </div>
        </div>
        <div className="field">
          <label htmlFor="plan-keep">Keep</label>
          <input
            id="plan-keep"
            type="number"
            min={1}
            max={365}
            value={keep}
            disabled={ignored}
            onChange={(event) => setKeep(event.target.value)}
            aria-invalid={keepInvalid ? true : undefined}
            aria-describedby="plan-keep-hint"
          />
          <div id="plan-keep-hint" className={keepInvalid ? "field__error" : "field__hint"}>
            {ignored ? "No effect: the bucket's lifecycle rules delete old backups." : "From 1 to 365 of this installation's newest."}
          </div>
        </div>
      </div>
      <div className="backup-grid">
        <div className="field">
          <label htmlFor="plan-passphrase">{schedule.passphraseSet ? "New passphrase" : "Passphrase"}</label>
          <input
            id="plan-passphrase"
            type="password"
            value={passphrase}
            placeholder={schedule.passphraseSet ? "Stored. Leave empty to keep it" : undefined}
            onChange={(event) => setPassphrase(event.target.value)}
            autoComplete="new-password"
            aria-describedby="plan-passphrase-hint"
            aria-invalid={passphraseError ? true : undefined}
          />
          <div id="plan-passphrase-hint" className={passphraseError ? "field__error" : "field__hint"}>
            {touched && passphraseMissing ? "Set a passphrase to turn the schedule on. " : ""}
            At least {minPassphrase} characters{passphrase.length > 0 ? ` (${passphrase.length} so far)` : ""}. It cannot be
            recovered and a restore needs it: keep a copy away from the server.
          </div>
        </div>
        <div className="field">
          <label htmlFor="plan-repeat">Repeat it</label>
          <input
            id="plan-repeat"
            type="password"
            value={repeat}
            onChange={(event) => setRepeat(event.target.value)}
            autoComplete="new-password"
            aria-invalid={mismatch ? true : undefined}
            aria-describedby={mismatch ? "plan-repeat-error" : undefined}
          />
          {mismatch ? (
            <div id="plan-repeat-error" className="field__error">
              The passphrases differ.
            </div>
          ) : null}
        </div>
      </div>
      <SecretsSwitch id="plan-secrets" checked={includeSecrets} onChange={setIncludeSecrets} counts={counts} />
      {failure ? <Callout kind="danger" title={failure} alert /> : null}
      <div className="button-row">
        <button type="submit" className="button button--primary">
          <Save size={15} aria-hidden="true" />
          Save
        </button>
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
