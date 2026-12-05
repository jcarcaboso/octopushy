import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleX, Clock, Info, KeyRound, Layers, Lock, Pencil, Play, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api, unwrap } from "../../../api/client";
import { keys } from "../../../api/queries";
import { Callout } from "../../../components/Callout";
import { RelativeTime } from "../../../components/RelativeTime";
import { Spinner } from "../../../components/States";
import {
  describeSchedule,
  failureIsLatest,
  failureMessage,
  keepIgnored,
  runFailure,
  successIsStale,
  type BackupSchedule,
} from "../../../lib/backupSchedule";
import { plural } from "../../../lib/format";
import type { PasswordAsk } from "./PasswordDialog";
import { PlanForm } from "./PlanForm";
import type { BackupSummary } from "./parts";

function Fact({ icon, tone, title, children }: { icon: ReactNode; tone?: "warning"; title?: string; children: ReactNode }) {
  return (
    <span className="backup-fact" data-tone={tone} title={title}>
      {icon}
      {children}
    </span>
  );
}

const iconProps = { size: 14, "aria-hidden": true } as const;

/** The plan: what holds wherever backups go, how it went last, and its form. */
export function Plan({ schedule, counts, ask, onSaved }: {
  schedule: BackupSchedule;
  counts: BackupSummary | undefined;
  ask: (ask: PasswordAsk) => void;
  onSaved: (next: BackupSchedule) => void;
}) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  async function runNow() {
    setStarting(true);
    setRunError(null);
    setStarted(false);
    setSaved(false);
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

  const running = schedule.running;
  const ignored = keepIgnored(schedule);
  return (
    <section className="backup-plan" aria-label="The plan">
      <div className="backup-plan__line">
        <h2 className="backup-plan__name">The plan</h2>
        <div className="backup-plan__facts">
          <Fact icon={<Clock {...iconProps} />}>{schedule.enabled ? describeSchedule(schedule.schedule, schedule.timezone) : "Off"}</Fact>
          <Fact icon={<Layers {...iconProps} />} title={ignored ? "Old backups are left to the bucket's lifecycle rules." : undefined}>
            {ignored ? "Keeps all" : `Keeps ${schedule.keep}`}
          </Fact>
          {schedule.passphraseSet ? (
            <Fact icon={<Lock {...iconProps} />}>Passphrase set</Fact>
          ) : (
            <Fact icon={<TriangleAlert {...iconProps} />} tone="warning">
              No passphrase
            </Fact>
          )}
          <Fact icon={<KeyRound {...iconProps} />}>{schedule.includeSecrets ? "Secrets included" : "Secrets left out"}</Fact>
        </div>
        <div className="button-row">
          {editing ? null : (
            <button
              type="button"
              className="button button--small"
              onClick={() => {
                setSaved(false);
                setEditing(true);
              }}
            >
              <Pencil size={13} aria-hidden="true" />
              Edit
            </button>
          )}
          {schedule.passphraseSet ? (
            <button type="button" className="button button--small" disabled={running || starting} onClick={() => void runNow()}>
              <Play size={13} aria-hidden="true" />
              Back up now
            </button>
          ) : null}
        </div>
      </div>
      {editing ? (
        <PlanForm
          schedule={schedule}
          counts={counts}
          ask={ask}
          onSaved={(next) => {
            onSaved(next);
            setEditing(false);
            setSaved(true);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <Status schedule={schedule} />
          {running || started || runError || saved ? (
            <div className="backup-plan__notes">
              {running ? (
                <p className="muted" role="status">
                  <Spinner label="Writing" /> A backup is being written.
                </p>
              ) : null}
              {started && !running ? <Callout kind="success" title="The backup finished. Its result is above." /> : null}
              {runError ? <Callout kind="danger" title={runError} alert /> : null}
              {saved && !running && !started ? <Callout kind="success" title="The plan was saved." /> : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/** One line: what went wrong, on or off; else off and what to do next; else the last and next backups and where they go. */
function Status({ schedule }: { schedule: BackupSchedule }) {
  const { lastRun } = schedule;
  const where = schedule.destinationKind === "s3" ? "the S3 bucket" : "the NAS directory";
  const lastGood = lastRun.successAt ? (
    <span>
      Last good backup <RelativeTime value={lastRun.successAt} />
    </span>
  ) : (
    <span>No scheduled backup has succeeded yet.</span>
  );
  if (lastRun.consecutiveFailures > 0 || failureIsLatest(lastRun))
    return (
      <div className="backup-plan__status" data-tone="danger">
        <CircleX size={16} aria-hidden="true" />
        <span className="stack stack--tiny">
          <span>
            <b>
              {lastRun.consecutiveFailures > 0
                ? `The last ${plural(lastRun.consecutiveFailures, "backup has", "backups have")} failed.`
                : "The last backup failed."}
            </b>{" "}
            {failureMessage(lastRun.failureCode)}
          </span>
          {lastRun.failureDetail ? <span className="mono small">{lastRun.failureDetail}</span> : null}
        </span>
        <span className="stack stack--tiny backup-plan__when">
          <span>
            Failed <RelativeTime value={lastRun.failureAt} />
          </span>
          {lastGood}
        </span>
      </div>
    );
  if (!schedule.enabled)
    return (
      <div className="backup-plan__status">
        <Info size={15} aria-hidden="true" />
        <span>
          Scheduled backups are off.{" "}
          {schedule.passphraseSet ? "Edit the plan to turn them on." : "Choose a place below, then set a passphrase here to turn them on."}
        </span>
      </div>
    );
  if (successIsStale(schedule))
    return (
      <div className="backup-plan__status" data-tone="warning">
        <TriangleAlert size={15} aria-hidden="true" />
        <span>
          <b>No recent backup.</b>
        </span>
        {lastGood}
        <span>
          Goes to <b>{where}</b>
        </span>
      </div>
    );
  return (
    <div className="backup-plan__status">
      <CircleCheck size={15} aria-hidden="true" />
      <span>
        Last backup <b>{lastRun.successAt ? <RelativeTime value={lastRun.successAt} /> : "none yet"}</b>
      </span>
      <span>
        Next <b>{schedule.nextRunAt ? <RelativeTime value={schedule.nextRunAt} /> : "—"}</b>
      </span>
      <span>
        Goes to <b>{where}</b>
      </span>
    </div>
  );
}
