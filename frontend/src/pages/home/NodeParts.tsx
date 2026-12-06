import { Power } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { KindTile } from "../../components/KindTile";
import { StateMark } from "../../components/StateMark";
import { useNow } from "../../components/useNow";
import { WakeDialog } from "../../components/WakeHost";
import { plural } from "../../lib/format";
import type { NodeEntry } from "../../lib/inventory";
import { paths } from "../../lib/paths";
import { useViewPrefs } from "../../lib/viewPrefs";
import { canWake } from "../../lib/wake";
import { nodeStatus, sinceWhen } from "./model";
import { allocationOf, gib, nodeId } from "../../lib/capacity";

/** One meter: its word, the bar in the node hue (caution from 85%), and the figure. */
function Meter({ label, name, fraction, figure }: { label: string; name: string; fraction: number | null; figure: string }) {
  const percent = fraction === null || !Number.isFinite(fraction) ? null : Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div className="hmeter">
      <span>{label}</span>
      {percent === null ? (
        <span className="hbar" />
      ) : (
        <span
          className="hbar"
          data-hot={percent >= 85 ? "" : undefined}
          role="meter"
          aria-label={`${label} on ${name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={figure}
        >
          <i style={{ width: `${percent}%` }} />
        </span>
      )}
      <b>{percent === null ? "—" : figure}</b>
    </div>
  );
}

/** CPU and memory now; in Advanced (technical columns) also what is given to the machines. */
export function NodeMeters({ node }: { node: NodeEntry }) {
  const { show } = useViewPrefs();
  const { host } = node;
  const mem = host.memoryBytes !== null && host.maxMemoryBytes ? host.memoryBytes / host.maxMemoryBytes : null;
  const given = allocationOf(node);
  return (
    <>
      <Meter label="CPU" name={host.name} fraction={host.cpu} figure={host.cpu === null ? "" : `${Math.round(host.cpu * 100)}%`} />
      <Meter
        label="Mem"
        name={host.name}
        fraction={mem}
        figure={host.memoryBytes !== null && host.maxMemoryBytes ? `${gib(host.memoryBytes)} of ${gib(host.maxMemoryBytes)} GiB` : ""}
      />
      {show("tech") && host.maxCpu && host.maxMemoryBytes ? (
        <div className="hnode__alloc">
          {given.cores} of {plural(host.maxCpu, "core")} and {gib(given.memoryBytes)} of {gib(host.maxMemoryBytes)} GiB allocated
        </div>
      ) : null}
    </>
  );
}

/** Wake, behind its confirmation, where the node can be woken. */
export function WakeButton({ node }: { node: NodeEntry }) {
  const [open, setOpen] = useState(false);
  if (!canWake(node.host, node.installation.observeError !== null)) return null;
  return (
    <>
      <button type="button" className="button button--small hwake" onClick={() => setOpen(true)} aria-label={`Wake ${node.host.name}`}>
        <Power size={15} aria-hidden="true" />
        Wake
      </button>
      {open ? <WakeDialog installationId={node.installation.id} host={node.host} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Since when it does not answer, and Wake. */
export function NodeOfflineLine({ node, count }: { node: NodeEntry; count?: boolean }) {
  const now = useNow();
  const since = sinceWhen(node.checks.find((c) => c.status === "down")?.since ?? null, now);
  const words = [since ? `Since ${since}` : null, count ? plural(node.machines.length, "machine") : null].filter(Boolean).join(" · ");
  return (
    <div className="hnode__down">
      {words ? <span>{words}</span> : null}
      <WakeButton node={node} />
    </div>
  );
}

/** A node on Home's strip: CPU and memory now, or Offline with Wake. The whole card opens its panel. */
export function NodeCard({ node }: { node: NodeEntry }) {
  const status = nodeStatus(node);
  const offline = status?.status === "offline";
  return (
    <li className="hnode hcard">
      <div className="hnode__head">
        <KindTile kind="node" />
        <Link className="hnode__name hcard__link" to={paths.nodePeek(nodeId(node))}>
          {node.host.name}
        </Link>
        <span className="hnode__end">{status ? <StateMark status={status.status} label={status.label} /> : plural(node.machines.length, "machine")}</span>
      </div>
      {offline ? <NodeOfflineLine node={node} count /> : <NodeMeters node={node} />}
    </li>
  );
}
