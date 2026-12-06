import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { Link, useParams } from "react-router";
import { KindTile } from "../components/KindTile";
import { RelativeTime } from "../components/RelativeTime";
import { ErrorMessage, NotFound, PageSkeleton } from "../components/States";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { useHashScroll } from "../components/useHashScroll";
import { findNode } from "../lib/capacity";
import { useDownNow } from "../lib/labNow";
import { paths } from "../lib/paths";
import { NodeActions, NodeSections, NodeState, NodeSub } from "./nodes/NodeDetail";
import { nodeRow } from "./nodes/rows";

/** One node on its own page: the panel's content with more room; in Advanced, everything Proxmox reports and the definition. */
export function NodePage() {
  const { id = "" } = useParams();
  const { nodes, ready, error } = useDownNow();
  const node = findNode(nodes, id);
  const row = useMemo(() => (node ? nodeRow(node) : null), [node]);
  useDocumentTitle(row?.name);
  useHashScroll(Boolean(row));

  if (!row) {
    if (!ready && !error) return <PageSkeleton rows={4} />;
    return error ? <ErrorMessage error={error} title="The node could not be loaded" /> : <NotFound what="node" />;
  }

  const { installation } = row.node;
  return (
    <div className="detail-page">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link to={paths.nodes}>Nodes</Link>
        <ChevronRight size={14} aria-hidden="true" />
        <span aria-current="page">{row.name}</span>
      </nav>
      <header className="detail-head">
        <KindTile kind="node" size="xl" />
        <h1>{row.name}</h1>
        <NodeState row={row} variant={row.attention ? "solid" : "plain"} />
        <div className="detail-head__actions">
          <NodeActions row={row} size="page" />
        </div>
      </header>
      <div className="detail-sub">
        <NodeSub row={row} />
        {installation.observedAt ? (
          <span>
            Observed <RelativeTime value={installation.observedAt} />
          </span>
        ) : (
          <span>Not observed yet</span>
        )}
      </div>
      {error ? <ErrorMessage error={error} title="Showing the last data; refreshing failed" /> : null}
      <NodeSections row={row} mode="page" />
    </div>
  );
}
