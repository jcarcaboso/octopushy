import { HardDrive } from "lucide-react";
import type { ReactNode } from "react";
import { nasSetupUrl, type BackupSchedule } from "../../../lib/backupSchedule";
import { formatBytes } from "../../../lib/format";
import { DestinationProblem, Files, PruneWarning, StateBadge } from "./parts";

/**
 * The NAS directory: nothing to fill in, as the path is set when Octopushy is deployed. The server reports it only while
 * it is the destination, so its state shows from then.
 */
export function NasPane({ schedule, inUse, sendHere, notes }: {
  schedule: BackupSchedule;
  inUse: boolean;
  sendHere: ReactNode;
  notes: ReactNode;
}) {
  const reported = schedule.destination.kind === "directory";
  const { destination } = schedule;
  const failing = reported && destination.state !== "available";
  return (
    <>
      <div className="backup-pane__head">
        <HardDrive size={20} aria-hidden="true" />
        <h2>NAS directory</h2>
        {reported ? <StateBadge schedule={schedule} /> : null}
        <div className="button-row">{inUse ? null : sendHere}</div>
      </div>
      {notes}
      {inUse ? <DestinationProblem schedule={schedule} /> : null}
      <dl className="backup-conn">
        <div>
          <dt>Directory in the container</dt>
          <dd>{reported ? (destination.directory ?? destination.location) : "—"}</dd>
        </div>
        <div>
          <dt>Mounted from</dt>
          <dd>{reported && destination.label ? destination.label : "—"}</dd>
        </div>
        <div>
          <dt>Free space</dt>
          <dd>{reported && destination.freeBytes !== null ? formatBytes(destination.freeBytes) : "—"}</dd>
        </div>
      </dl>
      {inUse && failing ? null : (
        <p className="muted small">
          {failing ? "Nothing usable is mounted here yet. " : ""}
          The path is set when Octopushy is deployed, so there is nothing to fill in here.{" "}
          <a href={nasSetupUrl} target="_blank" rel="noreferrer">
            How to mount a NAS share
          </a>
        </p>
      )}
      {inUse ? <PruneWarning schedule={schedule} /> : null}
      {inUse ? <Files schedule={schedule} /> : reported ? null : <p className="muted small">Its state is checked once backups are sent here.</p>}
    </>
  );
}
