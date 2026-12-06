import { ChevronRight } from "lucide-react";
import { Link, useParams } from "react-router";
import { isNotFound } from "../api/client";
import { MachineTile } from "../components/KindTile";
import { RelativeTime } from "../components/RelativeTime";
import { StateMark } from "../components/StateMark";
import { ErrorMessage, NotFound, PageSkeleton } from "../components/States";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { useHashScroll } from "../components/useHashScroll";
import { paths } from "../lib/paths";
import { useViewPrefs } from "../lib/viewPrefs";
import { MachineActions, MachineSections, MachineWhere } from "./machines/MachineDetail";
import { shownState, useMachineModel, useMachineRows } from "./machines/useMachines";

/** One machine on its own page: the panel's content with more room, its whole run history and, in Advanced, its definition. */
export function GuestPage() {
  const { id = "" } = useParams();
  const { rows } = useMachineRows();
  const { show } = useViewPrefs();
  const row = rows.find((r) => r.id === id) ?? null;
  const { model, isPending, error } = useMachineModel(id, row);
  useDocumentTitle(model?.guest.name);
  useHashScroll(Boolean(model?.detail));

  if (!model) {
    if (isPending) return <PageSkeleton rows={4} />;
    return isNotFound(error) ? <NotFound what="machine" /> : <ErrorMessage error={error} title="The machine could not be loaded" />;
  }

  const { guest, detail } = model;
  const s = shownState(model);
  return (
    <div className="detail-page">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link to={paths.machines}>Machines</Link>
        <ChevronRight size={14} aria-hidden="true" />
        <span aria-current="page">{guest.name}</span>
      </nav>
      <header className="detail-head">
        <MachineTile type={guest.type} kind={guest.observed?.kind} size="xl" />
        <h1>{guest.name}</h1>
        <StateMark status={s.status} label={s.label} variant={row?.attention ? "solid" : "plain"} />
        <div className="detail-head__actions">
          <MachineActions model={model} mode="page" />
        </div>
      </header>
      <div className="detail-sub">
        <MachineWhere model={model} />
        {show("tech") ? <span className="mono">{guest.address}</span> : null}
        {detail?.appliedAt ? (
          <span>
            Applied <RelativeTime value={detail.appliedAt} />
          </span>
        ) : null}
      </div>
      {error && detail ? <ErrorMessage error={error} title="Showing the last data; refreshing failed" /> : null}
      <MachineSections model={model} mode="page" />
    </div>
  );
}
