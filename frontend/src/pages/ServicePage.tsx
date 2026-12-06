import { ChevronRight } from "lucide-react";
import { Link, useParams } from "react-router";
import { isNotFound } from "../api/client";
import { RelativeTime } from "../components/RelativeTime";
import { ServiceIcon } from "../components/ServiceIcon";
import { StateMark } from "../components/StateMark";
import { ErrorMessage, NotFound, PageSkeleton } from "../components/States";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { paths } from "../lib/paths";
import { ServiceActions, ServiceSections, ServiceWhere } from "./services/ServiceDetail";
import { shownState } from "./services/rows";
import { useServiceModel } from "./services/useServiceModel";
import { useServiceRows } from "./services/useServiceRows";

/** One service on its own page: the panel's content with more room, its whole run history and, in Advanced, its definition. */
export function ServicePage() {
  const { id = "" } = useParams();
  const { rows } = useServiceRows();
  const row = rows.find((r) => r.id === id) ?? null;
  const { model, isPending, error } = useServiceModel(id, row);
  useDocumentTitle(model?.service.name);

  if (!model) {
    if (isPending) return <PageSkeleton rows={4} />;
    return isNotFound(error) ? <NotFound what="service" /> : <ErrorMessage error={error} title="The service could not be loaded" />;
  }

  const { service, detail } = model;
  const s = shownState(row, service);
  return (
    <div className="detail-page">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link to={paths.services}>Services</Link>
        <ChevronRight size={14} aria-hidden="true" />
        <span aria-current="page">{service.name}</span>
      </nav>
      <header className="detail-head">
        <ServiceIcon service={service} size="xl" />
        <h1>{service.name}</h1>
        <StateMark status={s.status} label={s.label} variant={row?.attention ? "solid" : "plain"} />
        <div className="detail-head__actions">
          <ServiceActions model={model} size="page" />
        </div>
      </header>
      <div className="detail-sub">
        <ServiceWhere model={model} />
        <span className="mono">{service.address}</span>
        {detail?.appliedAt ? (
          <span>
            Deployed <RelativeTime value={detail.appliedAt} />
          </span>
        ) : null}
      </div>
      {error && detail ? <ErrorMessage error={error} title="Showing the last data; refreshing failed" /> : null}
      <ServiceSections model={model} mode="page" />
    </div>
  );
}
