import type { ReactNode } from "react";
import type { components } from "../../../api/schema";
import { StateMark } from "../../../components/StateMark";
import { Callout } from "../../../components/Callout";
import { RelativeTime } from "../../../components/RelativeTime";
import { EmptyRow, Table } from "../../../components/Table";
import { destinationState, nasSetupUrl, type BackupSchedule } from "../../../lib/backupSchedule";
import { formatBytes, plural } from "../../../lib/format";

export type BackupSummary = components["schemas"]["BackupSummaryDto"];

const toneStatus = { success: "active", warning: "slow", danger: "failed" } as const;

/** Whether the place can take a backup now, as its state mark. */
export function StateBadge({ schedule }: { schedule: BackupSchedule }) {
  const state = destinationState(schedule);
  return <StateMark status={toneStatus[state.tone]} label={state.label} />;
}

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
          <>Secret values and <code>system/</code> keys are in the file.</>
        ) : (
          <>
            Leaves out {counts ? plural(counts.secretEntries, "secret entry", "secret entries") : "every secret entry"} and{" "}
            {counts ? plural(counts.systemKeys, "system/ key") : "every system/ key"}. After a restore,{" "}
            {counts ? plural(counts.agents, "agent") : "every agent"} must enroll again, the Git credential and the webhook must be
            entered again, and SSH reaches created machines only after their next provision run.
          </>
        )}
      </div>
    </div>
  );
}

const setupLink = (text: ReactNode) => (
  <a href={nasSetupUrl} target="_blank" rel="noreferrer">
    {text}
  </a>
);

/** Why the destination cannot take a backup now, and where to look. */
export function DestinationProblem({ schedule }: { schedule: BackupSchedule }) {
  const { destination } = schedule;
  if (destination.state === "available") return null;
  const s3 = destination.kind === "s3";
  let what: ReactNode;
  if (s3)
    what =
      destination.state === "missing" ? (
        <>The endpoint says the bucket does not exist. Octopushy never creates it.</>
      ) : (
        <>The credentials were refused, no secret key is stored, or the endpoint did not answer within five seconds.</>
      );
  else if (destination.state === "missing") what = <>The NAS share is not mounted, or not bound into the container. {setupLink("How to mount a NAS share")}</>;
  else if (destination.state === "not-writable") what = <>The server may not create a file here, or the share is read-only. {setupLink("How to mount a NAS share")}</>;
  else what = <>The directory could not be read within five seconds, as a share that is down may not.</>;
  return (
    <Callout kind="danger" title={s3 ? "The bucket could not be listed" : "Backups cannot be written to this directory"}>
      <p>{what}</p>
      {destination.detail ? <p className="mono small">{destination.detail}</p> : null}
    </Callout>
  );
}

/** A bucket reached over plain http: the backups are encrypted, the requests are not. */
export function InsecureWarning() {
  return (
    <Callout kind="warning" title="The S3 endpoint uses plain http">
      <p>The backups are still encrypted and the secret key is never sent, but file names and requests cross the network in the clear.</p>
    </Callout>
  );
}

/** Old backups the last run could not delete. The backup itself was taken. */
export function PruneWarning({ schedule }: { schedule: BackupSchedule }) {
  const warning = schedule.lastRun.pruneWarning;
  if (!warning) return null;
  return (
    <Callout kind="warning" title="Some old backups were not deleted">
      <p className="small">{warning}</p>
    </Callout>
  );
}

/** This installation's files at the place in use. */
export function Files({ schedule }: { schedule: BackupSchedule }) {
  const s3 = schedule.destination.kind === "s3";
  return (
    <div className="stack stack--small">
      <h3 className="backup-label">Files · {schedule.files.length}</h3>
      <Table label="Scheduled backup files" className="backup-files">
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
                : s3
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
          {plural(schedule.otherFiles, "other backup file")} {s3 ? "under this prefix" : "in this directory"}{" "}
          {schedule.otherFiles === 1 ? "belongs" : "belong"} to other installations. Octopushy never deletes them.
        </p>
      ) : null}
    </div>
  );
}
