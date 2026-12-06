import { ChevronDown } from "lucide-react";
import { useId, useState, type CSSProperties } from "react";
import { Link } from "react-router";
import { DayStrip } from "../../components/DayStrip";
import { KindTile, MachineTile } from "../../components/KindTile";
import { ServiceIcon } from "../../components/ServiceIcon";
import { StateMark } from "../../components/StateMark";
import { machineNoun } from "../../lib/format";
import { waitingStatus, type MachineEntry, type NodeEntry } from "../../lib/inventory";
import { paths } from "../../lib/paths";
import { useViewPrefs } from "../../lib/viewPrefs";
import { tucked, type ServiceRow } from "../services/rows";
import { machineMark } from "../machines/rows";
import { nodeStatus, serviceFine, shortLabel } from "./model";
import { NodeMeters, NodeOfflineLine } from "./NodeParts";
import { nodeId } from "../../lib/capacity";

/** A service on the map: its logo and name; when it is not fine, its state's icon, with the word as tooltip and for screen readers. */
function ServiceChip({ row, offline }: { row: ServiceRow; offline: boolean }) {
  // On an offline node the column says it; the tile adds nothing.
  const fine = offline || serviceFine(row);
  return (
    <li>
      <Link className="stile" to={paths.servicePeek(row.id)} data-tone={fine ? undefined : ""} title={fine ? row.service.name : undefined}>
        <ServiceIcon service={row.service} size="s" />
        <span className="stile__n">{row.service.name}</span>
        {fine ? null : (
          <>
            {" "}
            <StateMark status={row.state} label={shortLabel(row)} iconOnly />
          </>
        )}
      </Link>
    </li>
  );
}

/** A machine as a card: its tile, name and state when it is not fine, then its services as named tiles. */
function MachineCard({ machine, node, rows, offline }: { machine: MachineEntry; node: NodeEntry; rows: Map<string, ServiceRow>; offline: boolean }) {
  const { show } = useViewPrefs();
  const [unfolded, setUnfolded] = useState(false);
  const { guest } = machine;
  // A machine on an offline node says nothing of its own: the column says it.
  const mark = offline ? null : machineMark(machine, node);
  const status = mark?.shown ? mark : null;
  const all = machine.services.map((s) => rows.get(s.service.id)).filter((r): r is ServiceRow => Boolean(r));
  const shown = show("nolink") || unfolded ? all : all.filter((r) => !tucked(r));
  const hidden = all.length - shown.length;
  const tech = [guest.vmid !== null ? `${machineNoun(guest.type, guest.observed?.kind) === "VM" ? "VM" : "CT"} ${guest.vmid}` : null, guest.accessAddress, guest.workflow?.resolved ?? guest.workflow?.reference]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="mapm hcard">
      <div className="mapm__head">
        <MachineTile type={guest.type} kind={guest.observed?.kind} size="s" />
        <Link className="mapm__name hcard__link" to={paths.machinePeek(guest.id)}>
          {guest.name}
        </Link>
        {status ? <StateMark status={status.status} label={status.status === waitingStatus ? "Waiting" : status.label} /> : null}
      </div>
      {show("tech") && tech ? <div className="mapm__tech">{tech}</div> : null}
      {shown.length > 0 ? (
        <ul className="stiles" aria-label={`Services on ${guest.name}`}>
          {shown.map((row) => (
            <ServiceChip key={row.id} row={row} offline={offline} />
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? (
        <button type="button" className="morelink mapm__more" onClick={() => setUnfolded(true)}>
          {hidden} more without a link
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
}

/** A node as a column: its head and meters, or Offline with Wake, then its machines. */
function NodeColumn({ node, rows }: { node: NodeEntry; rows: Map<string, ServiceRow> }) {
  const { show } = useViewPrefs();
  const id = useId();
  const status = nodeStatus(node);
  const offline = status?.status === "offline";
  return (
    <section className={offline ? "mapn mapn--off" : "mapn"} aria-labelledby={id}>
      <Link className="mapn__head" to={paths.nodePeek(nodeId(node))}>
        <KindTile kind="node" />
        <h3 className="mapn__name" id={id}>
          {node.host.name}
        </h3>
        {status ? <StateMark status={status.status} label={status.label} /> : null}
      </Link>
      {offline ? (
        <NodeOfflineLine node={node} />
      ) : (
        <div className="mapn__meters">
          <NodeMeters node={node} />
        </div>
      )}
      {show("uptime") && node.checks.length > 0 ? (
        <div className="mapn__ticks">
          <DayStrip label={`Uptime of ${node.host.name}`} checks={node.checks} />
        </div>
      ) : null}
      {node.machines.length > 0 ? (
        <ul className="mapn__machines" aria-label={`Machines on ${node.host.name}`}>
          {node.machines.map((m) => (
            <MachineCard key={m.key} machine={m} node={node} rows={rows} offline={offline} />
          ))}
        </ul>
      ) : null}
      {show("unmanaged") && node.unmanaged.length > 0 ? (
        <ul className="mapn__machines" aria-label={`Unmanaged on ${node.host.name}`}>
          {node.unmanaged.map(({ key, guest }) => (
            <li key={key} className="mapu">
              <MachineTile kind={guest.kind} size="s" />
              <span className="mapu__name">{guest.name ?? `${guest.vmid}`}</span>
              <StateMark status={guest.status === "stopped" ? "stopped" : "unmanaged"} variant="quiet" />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** The lab as a map: each node a column, wrapping to rows of three, its machines as cards, their services as named tiles. */
export function LabMap({ nodes, rows }: { nodes: NodeEntry[]; rows: ServiceRow[] }) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return (
    <div className="labmap" style={{ "--n": Math.max(1, Math.min(nodes.length, 3)) } as CSSProperties}>
      {nodes.map((node) => (
        <NodeColumn key={node.key} node={node} rows={byId} />
      ))}
    </div>
  );
}
