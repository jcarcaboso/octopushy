import { ChevronRight, RefreshCw, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import type { GuestConfiguration, GuestDiskReport } from "../../api/types";
import { RelativeTime } from "../../components/RelativeTime";
import { MachineActionDialog } from "../../components/topbar/actions";
import { machineCanTakeAction } from "../../lib/commands";
import { paths } from "../../lib/paths";
import type { MachineModel } from "./useMachines";

const GiB = 1024 ** 3;
type Tab = "summary" | "eligible" | "kept";
type Action = GuestConfiguration["actions"][number];

function fmtGiB(bytes: number): string {
  return (bytes / GiB).toFixed(1);
}

function diskTone(freePct: number): "ok" | "caution" | "fail" {
  if (freePct <= 10) return "fail";
  if (freePct <= 20) return "caution";
  return "ok";
}

function segmentsOf(report: GuestDiskReport) {
  const size = Math.max(report.filesystem.sizeBytes, 1);
  const used = Math.max(0, size - report.filesystem.freeBytes);
  const reclaim = Math.min(report.reclaimableBytes, used);
  const keptVis = Math.min(report.keptBytes, Math.max(0, used - reclaim));
  const other = Math.max(0, used - reclaim - keptVis);
  const pct = (v: number) => (v / size) * 100;
  return {
    reclaimPct: pct(reclaim),
    keptPct: pct(keptVis),
    otherPct: pct(other),
    duExceedsUsed: report.reclaimableBytes + report.keptBytes > used + GiB,
  };
}

/**
 * Option B: a dedicated Disk section on the machine panel and page, rendered only when the machine has a disk report.
 * Shows free space, a proportional reclaimable/kept/system bar, and tabs for summary, reclaimable and largest kept paths.
 */
export function MachineDisk({ model }: { model: MachineModel }) {
  const report = model.detail?.diskReport;
  const headingId = useId();
  const [tab, setTab] = useState<Tab>("summary");
  const [pendingAction, setPendingAction] = useState<Action | null>(null);

  if (!report) return null;

  const { filesystem: fs } = report;
  const freePct = Math.round((fs.freeBytes / Math.max(fs.sizeBytes, 1)) * 100);
  const tone = diskTone(freePct);
  const segs = segmentsOf(report);
  const reclaimTone = report.reclaimableBytes >= 5 * GiB ? "caution" : "ok";

  const config = model.detail?.configuration;
  const canAct = Boolean(config && machineCanTakeAction(model.guest, model.row?.node ?? null, config.refused));
  const refreshAction = canAct && config
    ? (config.actions.find((a) => a.id === "disk-report")
      ?? (report.action !== "clean-disk" ? config.actions.find((a) => a.id === report.action) : null)
      ?? null)
    : null;
  const cleanAction = canAct && config ? config.actions.find((a) => a.id === "clean-disk") ?? null : null;
  const notableDeletedOpen = report.deletedOpen.filter((d) => d.sizeText !== "0.0 GiB");

  const eligibleCats = report.categories.filter((c) => c.eligibleBytes > 0).sort((a, b) => b.eligibleBytes - a.eligibleBytes);
  const hasTabs = report.largestEligible.length > 0 || report.largestKept.length > 0;
  const activeTab: Tab =
    (tab === "eligible" && report.largestEligible.length === 0) || (tab === "kept" && report.largestKept.length === 0) ? "summary" : tab;

  return (
    <section className="psec mdisk" aria-labelledby={headingId}>
      <div className="psec__head">
        <h3 id={headingId}>Disk</h3>
        <span className="mdisk__fs mono">
          {fs.path} · {fs.type}
        </span>
        <span className="psec__end mdisk__meta">
          <span>
            #{report.runNumber} · <RelativeTime value={report.reportedAt} />
          </span>
          {refreshAction ? (
            <button
              type="button"
              className="mdisk__refresh"
              title={`Run ${refreshAction.id}`}
              onClick={() => setPendingAction(refreshAction)}
            >
              <RefreshCw size={13} aria-hidden="true" />
              Refresh
            </button>
          ) : null}
        </span>
      </div>

      <div className="mdisk__hero">
        <div className="mdisk__big" data-tone={tone}>
          {fmtGiB(fs.freeBytes)}
          <small>
            GiB free of {fmtGiB(fs.sizeBytes)} GiB ({freePct}%)
          </small>
        </div>
        {cleanAction && report.reclaimableBytes > 0 ? (
          <button
            type="button"
            className="mdisk__badge mdisk__badge--action"
            data-tone={reclaimTone}
            title={cleanAction.description ?? "Reclaim eligible disk space"}
            onClick={() => setPendingAction(cleanAction)}
          >
            <Trash2 size={13} aria-hidden="true" />
            Reclaim {fmtGiB(report.reclaimableBytes)} GiB
          </button>
        ) : (
          <span className="mdisk__badge" data-tone={reclaimTone}>
            {fmtGiB(report.reclaimableBytes)} GiB reclaimable
          </span>
        )}
      </div>

      <div
        className="mdisk__bar"
        role="img"
        aria-label={`${fmtGiB(fs.freeBytes)} GiB free of ${fmtGiB(fs.sizeBytes)} GiB, ${fmtGiB(report.reclaimableBytes)} GiB reclaimable, ${fmtGiB(report.keptBytes)} GiB kept`}
      >
        {report.reclaimableBytes > 0 ? (
          <span
            className="mdisk__seg mdisk__seg--reclaim"
            data-tone={reclaimTone}
            style={{ width: `${Math.max(segs.reclaimPct, 1.2)}%` }}
          />
        ) : null}
        {segs.keptPct > 0 ? <span className="mdisk__seg mdisk__seg--kept" style={{ width: `${segs.keptPct}%` }} /> : null}
        {segs.otherPct > 0 ? <span className="mdisk__seg mdisk__seg--other" style={{ width: `${segs.otherPct}%` }} /> : null}
      </div>

      <div className="mdisk__legend">
        <span className="mdisk__leg">
          <span className="mdisk__swatch mdisk__seg--reclaim" data-tone={reclaimTone} aria-hidden="true" />
          Reclaimable <b>{fmtGiB(report.reclaimableBytes)} GiB</b>
        </span>
        <span className="mdisk__leg">
          <span className="mdisk__swatch mdisk__seg--kept" aria-hidden="true" />
          Kept <b>{fmtGiB(report.keptBytes)} GiB</b>
          {segs.duExceedsUsed ? ` (${fs.type === "btrfs" ? "btrfs compressed" : "shared extents"})` : ""}
        </span>
        {segs.otherPct > 0.5 ? (
          <span className="mdisk__leg">
            <span className="mdisk__swatch mdisk__seg--other" aria-hidden="true" />
            System &amp; other
          </span>
        ) : null}
        <span className="mdisk__leg">
          <span className="mdisk__swatch mdisk__swatch--free" aria-hidden="true" />
          Free <b>{fmtGiB(fs.freeBytes)} GiB</b>
        </span>
      </div>

      {hasTabs ? (
        <div className="mdisk__tabs" role="tablist" aria-label="Disk report views">
          <button type="button" role="tab" aria-selected={activeTab === "summary"} onClick={() => setTab("summary")}>
            Summary
          </button>
          {report.largestEligible.length > 0 ? (
            <button type="button" role="tab" aria-selected={activeTab === "eligible"} onClick={() => setTab("eligible")}>
              Reclaimable ({report.largestEligible.length})
            </button>
          ) : null}
          {report.largestKept.length > 0 ? (
            <button type="button" role="tab" aria-selected={activeTab === "kept"} onClick={() => setTab("kept")}>
              Largest kept ({report.largestKept.length})
            </button>
          ) : null}
        </div>
      ) : null}

      {activeTab === "summary" ? (
        <div className="mdisk__summary">
          <div className="mdisk__cols">
            <div className="mdisk__card">
              <div className="mdisk__card-head">
                <span>Could free</span>
                <b>{fmtGiB(report.reclaimableBytes)} GiB</b>
              </div>
              {eligibleCats.length > 0 ? (
                <ul className="mdisk__list">
                  {eligibleCats.map((c) => (
                    <li key={c.category}>
                      <span>{c.category}</span>
                      <b>{fmtGiB(c.eligibleBytes)} GiB</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mdisk__empty">Nothing eligible to free.</p>
              )}
            </div>

            <div className="mdisk__card">
              <div className="mdisk__card-head">
                <span>Kept by guards</span>
                <b>{fmtGiB(report.keptBytes)} GiB</b>
              </div>
              {report.keptByReason.length > 0 ? (
                <ul className="mdisk__list">
                  {report.keptByReason.map((r) => (
                    <li key={r.reason}>
                      <span>{r.reason}</span>
                      <b>{fmtGiB(r.bytes)} GiB</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mdisk__empty">No guarded artifacts.</p>
              )}
            </div>
          </div>

          {notableDeletedOpen.length > 0 ? (
            <div className="mdisk__alert" role="note">
              <b>Deleted files still open:</b>{" "}
              <span className="mono">
                {notableDeletedOpen[0].sizeText ? `${notableDeletedOpen[0].sizeText} ` : ""}
                {notableDeletedOpen[0].path}
              </span>
              {notableDeletedOpen.length > 1 ? ` (+${notableDeletedOpen.length - 1} more)` : ""}
            </div>
          ) : null}

          {report.t3?.state === "unknown" ? (
            <div className="mdisk__alert mdisk__alert--caution" role="note">
              T3 state could not be read{report.t3.reason ? ` (${report.t3.reason})` : ""}, so every project is kept.
            </div>
          ) : null}
        </div>
      ) : null}

      {activeTab === "eligible" ? (
        <ul className="mdisk__paths" aria-label="Reclaimable paths">
          {report.largestEligible.map((item, idx) => (
            <li key={`${item.path}-${idx}`} className="mdisk__path">
              <div className="mdisk__path-main">
                <span className="mdisk__path-name mono" title={item.path}>
                  {item.path}
                </span>
                {item.detail ? <span className="mdisk__path-sub">{item.detail}</span> : null}
              </div>
              {item.sizeText ? <span className="mdisk__path-size mdisk__path-size--ok">{item.sizeText}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {activeTab === "kept" ? (
        <ul className="mdisk__paths" aria-label="Largest kept paths">
          {report.largestKept.map((item, idx) => (
            <li key={`${item.path}-${idx}`} className="mdisk__path">
              <div className="mdisk__path-main">
                <span className="mdisk__path-name mono" title={item.path}>
                  {item.path}
                </span>
                {item.detail ? <span className="mdisk__path-sub">{item.detail}</span> : null}
              </div>
              {item.sizeText ? <span className="mdisk__path-size">{item.sizeText}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mdisk__foot">
        <span>
          {report.t3?.state === "known" && report.t3.threads !== null && report.t3.threads !== undefined
            ? `T3: ${report.t3.threads} active ${report.t3.threads === 1 ? "thread" : "threads"}`
            : ""}
        </span>
        <Link className="psec__link" to={paths.run(report.runId)}>
          Open run #{report.runNumber}
          <ChevronRight size={14} aria-hidden="true" />
        </Link>
      </div>

      {pendingAction ? (
        <MachineActionDialog
          guest={model.guest}
          action={pendingAction.id}
          description={pendingAction.description}
          destructive={pendingAction.destructive}
          onClose={() => setPendingAction(null)}
        />
      ) : null}
    </section>
  );
}
