import { useQueryClient } from "@tanstack/react-query";
import { Cloud, Download, HardDrive, type LucideIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { api, unwrap } from "../../../api/client";
import { keys, useBackupSchedule, useBackupSummary } from "../../../api/queries";
import { Callout } from "../../../components/Callout";
import { RelativeTime } from "../../../components/RelativeTime";
import { ErrorMessage, Spinner } from "../../../components/States";
import {
  bucketSaved,
  destinationState,
  endpointHost,
  placeInUse,
  scheduleBody,
  scheduleFailure,
  schedulePoll,
  type BackupSchedule,
  type DestinationKind,
} from "../../../lib/backupSchedule";
import { DownloadPane } from "./DownloadPane";
import { NasPane } from "./NasPane";
import { PasswordDialog, type PasswordAsk } from "./PasswordDialog";
import { Plan } from "./Plan";
import { S3Pane } from "./S3Pane";

type Place = DestinationKind | "download";
const places: Place[] = ["s3", "directory", "download"];

/** The place selected at first: the one in use, or the S3 bucket before the schedule was ever saved. */
function firstPlace(schedule: BackupSchedule): Place {
  return placeInUse(schedule) ?? "s3";
}

/** What the last save said, shown in the pane it is about. */
interface Note {
  place: DestinationKind;
  kind: "success" | "danger";
  title: string;
  /** After backups were sent to a bucket: looking at it only lists it. */
  checkWrites?: boolean;
}

/** The Backup tab of the Settings page: the plan above, where backups go below. */
export function BackupTab() {
  const client = useQueryClient();
  const schedule = useBackupSchedule(schedulePoll.everyMs);
  const summary = useBackupSummary();
  const [chosen, setChosen] = useState<Place | null>(null);
  const [ask, setAsk] = useState<PasswordAsk | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const id = useId();

  const data = schedule.data;
  if (!data)
    return (
      <div className="stack">
        <ErrorMessage error={schedule.error} />
        {schedule.isPending ? <Spinner /> : null}
      </div>
    );

  const place = chosen ?? firstPlace(data);
  const inUse = placeInUse(data);

  function store(next: BackupSchedule) {
    // A first save puts a place in use; the selection stays where the operator is.
    setChosen(place);
    client.setQueryData(keys.backupSchedule, next);
  }

  function sendHere(kind: DestinationKind, current: BackupSchedule) {
    setNote(null);
    setAsk({
      title: "Change where backups go",
      confirmLabel: "Send backups here",
      note: "The next scheduled backup is written here. Files already in the other place stay there.",
      run: async (password) => {
        const next = await unwrap(
          api.PUT("/api/system/backup/schedule", { body: scheduleBody(current, password, { destinationKind: kind }) }),
        );
        store(next);
        setNote({ place: kind, kind: "success", title: "Scheduled backups now go here.", checkWrites: kind === "s3" });
      },
      failure: scheduleFailure,
      onFailure: (message) => setNote({ place: kind, kind: "danger", title: message }),
    });
  }

  const sendButton = (kind: DestinationKind) => (
    <button type="button" className="button button--small button--primary" onClick={() => sendHere(kind, data)}>
      Send scheduled backups here
    </button>
  );

  const notes = (kind: DestinationKind) =>
    note?.place === kind ? (
      <Callout kind={note.kind} title={note.title} alert={note.kind === "danger"}>
        {note.checkWrites ? <p>Looking at the bucket only lists it, so a key that may not write shows on the first backup. Use Back up now to check.</p> : null}
      </Callout>
    ) : null;

  const s3Line = s3Sub(data);
  const nasLine = nasSub(data, inUse === "directory");
  const select = (next: Place) => {
    setChosen(next);
    setNote(null);
  };

  return (
    <div className="backup-tab">
      <Plan
        schedule={data}
        counts={summary.data}
        ask={setAsk}
        onSaved={(next) => {
          setNote(null);
          store(next);
        }}
      />
      <h2 className="backup-label backup-label--section" id={`${id}-places`}>
        Where backups go
      </h2>
      <div className="backup-places">
        <div
          className="backup-places__list"
          role="tablist"
          aria-labelledby={`${id}-places`}
          onKeyDown={(event) => {
            const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
            if (!step) return;
            event.preventDefault();
            const next = places[(places.indexOf(place) + step + places.length) % places.length];
            select(next);
            document.getElementById(`${id}-tab-${next}`)?.focus();
          }}
        >
          <PlaceTab id={id} place="s3" selected={place} onSelect={select} icon={Cloud} name="S3 bucket" inUse={inUse === "s3"} sub={s3Line} />
          <PlaceTab id={id} place="directory" selected={place} onSelect={select} icon={HardDrive} name="NAS directory" inUse={inUse === "directory"} sub={nasLine} />
          <PlaceTab id={id} place="download" selected={place} onSelect={select} icon={Download} name="This computer" inUse={false} sub={{ text: "Download one now" }} />
        </div>
        <div className="backup-pane" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${place}`}>
          {place === "s3" ? (
            <S3Pane
              schedule={data}
              inUse={inUse === "s3"}
              ask={setAsk}
              onSaved={(next) => {
                store(next);
                setNote({ place: "s3", kind: "success", title: "The bucket was saved.", checkWrites: next.destinationKind === "s3" });
              }}
              sendHere={sendButton("s3")}
              notes={notes("s3")}
            />
          ) : place === "directory" ? (
            <NasPane schedule={data} inUse={inUse === "directory"} sendHere={sendButton("directory")} notes={notes("directory")} />
          ) : (
            <DownloadPane counts={summary.data} countsError={summary.error} ask={setAsk} />
          )}
        </div>
      </div>
      {data.changedAt ? (
        <p className="muted small backup-changed">
          Changed <RelativeTime value={data.changedAt} /> by {data.changedBy}
        </p>
      ) : null}
      <PasswordDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

interface Sub {
  text: string;
  tone?: "danger" | "warning";
}

function s3Sub(schedule: BackupSchedule): Sub {
  if (!bucketSaved(schedule)) return { text: "Not set up" };
  if (schedule.destination.kind === "s3" && schedule.destination.state !== "available") {
    const state = destinationState(schedule);
    return { text: schedule.destination.detail ? `${state.label}: ${schedule.destination.detail}` : state.label, tone: "danger" };
  }
  return { text: `${schedule.s3.bucket} at ${endpointHost(schedule.s3.endpoint ?? "")}` };
}

function nasSub(schedule: BackupSchedule, inUse: boolean): Sub {
  const { destination } = schedule;
  if (destination.kind !== "directory") return { text: "Not in use" };
  if (destination.state === "available") return { text: destination.label ?? destination.directory ?? destination.location };
  return { text: destinationState(schedule).label, tone: inUse && schedule.enabled ? "danger" : undefined };
}

function PlaceTab({ id, place, selected, onSelect, icon: Icon, name, inUse, sub }: {
  id: string;
  place: Place;
  selected: Place;
  onSelect: (place: Place) => void;
  icon: LucideIcon;
  name: string;
  inUse: boolean;
  sub: Sub;
}): ReactNode {
  const current = place === selected;
  return (
    <button
      type="button"
      role="tab"
      id={`${id}-tab-${place}`}
      className="backup-place"
      aria-selected={current}
      aria-controls={`${id}-panel`}
      tabIndex={current ? 0 : -1}
      onClick={() => onSelect(place)}
    >
      <Icon size={18} aria-hidden="true" />
      <span className="backup-place__name">
        {name}
        {inUse ? <span className="backup-place__inuse">In use</span> : null}
      </span>
      <span className="backup-place__sub" data-tone={sub.tone} title={sub.text}>
        {sub.text}
      </span>
    </button>
  );
}
