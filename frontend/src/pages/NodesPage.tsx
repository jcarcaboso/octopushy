import { Power, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { Bar } from "../components/Bar";
import { KindTile } from "../components/KindTile";
import { DataList, ListHead, RowLink, useListUrl, type Column, type SortState } from "../components/list";
import { NewMachineButton, NewMachineDialog, type AttachTarget } from "../components/NewMachine";
import { RelativeTime } from "../components/RelativeTime";
import { StateMark } from "../components/StateMark";
import { ErrorMessage, PageSkeleton } from "../components/States";
import { WakeDialog } from "../components/WakeHost";
import { findNode, fitOrder, formatFit, gib, GiB, parseFit, takesMachines, upFor, verdicts, type Verdict, type Want } from "../lib/capacity";
import { formatPercent, percentOf } from "../lib/inventory";
import { useDownNow } from "../lib/labNow";
import { paths } from "../lib/paths";
import { useViewPrefs } from "../lib/viewPrefs";
import { NodePanel, NodeState } from "./nodes/NodeDetail";
import { attachName, nodeRow, type NodeRow } from "./nodes/rows";

/** No column sorts by default: the rows keep their order, worst first, or best fit first with a size typed in. */
const defaultSort: SortState = { by: "order", desc: false };
/** A row names at most this many machines that are not fine; the rest are counted, in the node's panel. */
const chipLimit = 3;

/** The parameters that open New machine over the list, as /deploy used to be opened. */
const dialogParams = ["new", "node", "attach", "installation", "host", "name"];

/** A figure with its unit small after it, as Deck writes them. */
const Big = ({ value, unit }: { value: string | number; unit: string }) => (
  <div className="ncell__big">
    {value}
    <small>{unit}</small>
  </div>
);

/** On a phone the head is gone, so each cell says what it is. */
const CellLabel = ({ children }: { children: string }) => (
  <span className="ncell__label" aria-hidden="true">
    {children}
  </span>
);

/**
 * Every node, made to be compared: CPU and memory in use now, the cores and memory its machines were given, the machines
 * that are not fine, uptime. "Room for" asks which node has room for a machine of a size and answers on each row.
 */
export function NodesPage() {
  const { nodes, ready, error } = useDownNow();
  const { show, advanced } = useViewPrefs();
  const list = useListUrl(defaultSort);
  const navigate = useNavigate();
  const location = useLocation();
  const want = parseFit(list.get("fit"));
  const [wake, setWake] = useState<NodeRow | null>(null);

  const rows = useMemo(() => nodes.map(nodeRow), [nodes]);
  const fit = useMemo(() => (want ? verdicts(nodes, want) : null), [nodes, want]);
  const ordered = useMemo(() => {
    if (want) {
      const order = fitOrder(nodes, want).map((r) => r.node.key);
      return [...rows].sort((a, b) => order.indexOf(a.node.key) - order.indexOf(b.node.key));
    }
    return [...rows].sort((a, b) => Number(b.attention) - Number(a.attention) || Number(b.offline) - Number(a.offline) || a.name.localeCompare(b.name));
  }, [rows, nodes, want]);

  const closeDialog = () => {
    const next = new URLSearchParams(location.search);
    dialogParams.forEach((p) => next.delete(p));
    const search = next.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace: true });
  };

  if (!ready && !error) return <PageSkeleton rows={3} />;
  if (nodes.length === 0 && error) return <ErrorMessage error={error} title="The nodes could not be loaded" />;

  const verdictOf = (r: NodeRow): Verdict | null => fit?.get(r.node.key) ?? null;
  const verdictMark = (v: Verdict) => <StateMark status={v.status} label={v.label} variant={v.status === "up" && !v.best ? "quiet" : "plain"} />;

  const columns: Column<NodeRow>[] = [
    {
      id: "name",
      label: "Node",
      width: "minmax(170px, 1.3fr)",
      sort: (r) => r.name,
      cell: (r) => {
        const v = verdictOf(r);
        return (
          <div className="namecell">
            <KindTile kind="node" size="l" />
            <div className="namecell__main">
              <RowLink>{r.name}</RowLink>
              {/* Beside the panel only the name and the allocation stay: with a size typed in, the verdict takes the state's place. */}
              <div className="nrow__state">{v && list.peek !== null ? verdictMark(v) : <NodeState row={r} />}</div>
              {show("tech") ? (
                <div className="row__sub mono nrow__tech">
                  {r.node.installation.proxmoxVersion ? `Proxmox ${r.node.installation.proxmoxVersion}` : r.node.installation.address}
                </div>
              ) : null}
            </div>
          </div>
        );
      },
    },
    {
      id: "cpu",
      label: "CPU now",
      width: "minmax(92px, 1fr)",
      phone: "keep",
      sort: (r) => (r.offline || r.node.host.cpu === null ? -1 : r.node.host.cpu),
      cell: (r) =>
        r.offline ? (
          <div className="ncell ncell--off">
            {r.since ? (
              <>
                No answer since <RelativeTime value={r.since} />
              </>
            ) : r.lastSeen ? (
              <>
                Last seen <RelativeTime value={r.lastSeen} />
              </>
            ) : (
              "No answer"
            )}
          </div>
        ) : r.node.host.cpu !== null ? (
          <div className="ncell">
            <CellLabel>CPU now</CellLabel>
            <Big value={Math.round(r.node.host.cpu * 100)} unit="%" />
            <Bar used={r.node.host.cpu} total={1} hue="node" />
          </div>
        ) : (
          <span className="cell-dim">Not observed</span>
        ),
    },
    {
      id: "mem",
      label: "Memory now",
      width: "minmax(104px, 1fr)",
      phone: "keep",
      sort: (r) => (r.offline || r.node.host.memoryBytes === null || !r.node.host.maxMemoryBytes ? -1 : r.node.host.memoryBytes / r.node.host.maxMemoryBytes),
      cell: (r) => {
        const { host } = r.node;
        if (r.offline) {
          return r.wakeable ? (
            <button type="button" className="button button--small" onClick={() => setWake(r)} aria-label={`Wake ${r.name}`}>
              <Power size={15} aria-hidden="true" />
              Wake
            </button>
          ) : null;
        }
        if (host.memoryBytes === null || host.maxMemoryBytes === null) return null;
        return (
          <div className="ncell">
            <CellLabel>Memory now</CellLabel>
            <Big value={gib(host.memoryBytes)} unit={` of ${gib(host.maxMemoryBytes)} GiB`} />
            <Bar used={host.memoryBytes} total={host.maxMemoryBytes} hue="node" />
          </div>
        );
      },
    },
    {
      id: "cores",
      label: "Cores allocated",
      width: "minmax(92px, 1fr)",
      key: true,
      phone: "keep",
      sort: (r) => (r.node.host.maxCpu ? r.alloc.cores / r.node.host.maxCpu : -1),
      cell: (r) => {
        const total = r.node.host.maxCpu;
        if (total === null) return <span className="cell-dim">Not known</span>;
        const over = r.alloc.cores - total;
        return (
          <div className="ncell">
            <CellLabel>Cores allocated</CellLabel>
            <Big value={r.alloc.cores} unit={` of ${total}`} />
            <Bar used={r.alloc.cores} total={total} add={want && !r.offline ? want.cores : 0} soft />
            {over > 0 ? <div className="ncell__over">{over} over</div> : null}
          </div>
        );
      },
    },
    {
      id: "alloc",
      label: "Memory allocated",
      width: "minmax(104px, 1fr)",
      key: true,
      phone: "keep",
      sort: (r) => (r.node.host.maxMemoryBytes ? r.alloc.memoryBytes / r.node.host.maxMemoryBytes : -1),
      cell: (r) => {
        const total = r.node.host.maxMemoryBytes;
        if (total === null) return <span className="cell-dim">Not known</span>;
        const over = r.alloc.memoryBytes - total;
        return (
          <div className="ncell">
            <CellLabel>Memory allocated</CellLabel>
            <Big value={gib(r.alloc.memoryBytes)} unit={` of ${gib(total)} GiB`} />
            <Bar used={r.alloc.memoryBytes} total={total} add={want && !r.offline ? want.memoryGiB * GiB : 0} />
            {over > 0 ? <div className="ncell__over">{gib(over)} GiB over</div> : null}
          </div>
        );
      },
    },
    {
      id: "machines",
      label: "Machines",
      width: "minmax(150px, 2fr)",
      phone: "keep",
      sort: (r) => [r.troubled.length, r.alloc.machines],
      cell: (r) => (
        <div className="ncell ncell--machines">
          <CellLabel>Machines</CellLabel>
          <div className="ncell__big">{r.alloc.machines}</div>
          <div className="ncell__list">
          {r.troubled.length > 0 ? (
            <div className="nchips">
              {r.troubled.slice(0, chipLimit).map(({ entry, status, label }) => (
                <Link key={entry.key} className="nchip" to={paths.machinePeek(entry.guest.id)}>
                  <span className="nchip__name">{entry.guest.name}</span>
                  <StateMark status={status} label={label} />
                </Link>
              ))}
              {r.troubled.length > chipLimit ? (
                <Link className="nchip nchip--more" to={paths.nodePeek(r.id)} aria-label={`${r.troubled.length - chipLimit} more on ${r.name}`}>
                  {r.troubled.length - chipLimit} more
                </Link>
              ) : null}
            </div>
          ) : null}
          {show("unmanaged") && r.alloc.unmanaged > 0 ? <div className="row__sub">{r.alloc.unmanaged} unmanaged</div> : null}
          </div>
        </div>
      ),
    },
    {
      id: "up",
      label: "Uptime",
      width: "64px",
      phone: "keep",
      sort: (r) => (r.offline ? -1 : (r.node.host.uptimeSeconds ?? -1)),
      cell: (r) => {
        const month = percentOf(r.node.checks, "month");
        return (
          <div className="ncell">
            <CellLabel>Uptime</CellLabel>
            <div className="ncell__big">{r.offline ? "–" : (upFor(r.node.host.uptimeSeconds) ?? "–")}</div>
            {show("uptime") && month !== null ? <div className="row__sub">{formatPercent(month)}</div> : null}
          </div>
        );
      },
    },
    {
      id: "ctl",
      label: "",
      name: "Room and actions",
      width: "172px",
      end: true,
      phone: "keep",
      cell: (r) => {
        const v = verdictOf(r);
        return (
          <div className="ncell ncell--ctl">
            {v ? verdictMark(v) : null}
            {takesMachines(r.node) ? <NewMachineButton node={r.node.key} size={want} small primary={Boolean(v?.best)} /> : null}
          </div>
        );
      },
    },
  ];

  const attach = readAttach(location.search);
  const opening = list.get("new") !== null || attach !== null;
  const startNode = list.get("node");

  return (
    <div className="list-page nodes-page" data-fit={want ? "" : undefined} data-adv={advanced || undefined}>
      <ListHead kind="node" title="Nodes" count={rows.length} actions={<RoomFor want={want} onChange={(w) => list.set("fit", w ? formatFit(w) : null)} />} />
      {error ? <ErrorMessage error={error} title="Showing the last data; refreshing failed" /> : null}
      <DataList
        label="Nodes"
        rows={ordered}
        columns={columns}
        rowId={(r) => r.id}
        list={list}
        empty="No nodes yet. A node is a Proxmox installation in the lab repository."
        panel={(r) => <NodePanel row={r} want={want} />}
        lookup={(id) => {
          const node = findNode(nodes, id);
          return node ? rows.find((r) => r.node === node) : undefined;
        }}
        pageHref={(r) => paths.node(r.id)}
      />
      {wake ? <WakeDialog installationId={wake.node.installation.id} host={wake.node.host} onClose={() => setWake(null)} /> : null}
      {opening ? <NewMachineDialog node={startNode} size={want} attach={attach} onClose={closeDialog} /> : null}
    </div>
  );
}

/** "Room for N cores, N GiB": a size typed in, kept in the address once both figures are there. */
function RoomFor({ want, onChange }: { want: Want | null; onChange: (want: Want | null) => void }) {
  const [cores, setCores] = useState(want ? String(want.cores) : "");
  const [memory, setMemory] = useState(want ? String(want.memoryGiB) : "");
  const update = (c: string, m: string) => {
    setCores(c);
    setMemory(m);
    onChange(parseFit(`${c.trim()},${m.trim().replace(",", ".")}`));
  };
  return (
    <form className="fitbox" role="search" aria-label="Room for a machine" onSubmit={(e) => e.preventDefault()}>
      <label htmlFor="fit-cores">Room for</label>
      <input id="fit-cores" className="fitbox__in" inputMode="numeric" autoComplete="off" placeholder="2" value={cores}
        onChange={(e) => update(e.target.value.replace(/\D/g, ""), memory)} aria-describedby="fit-cores-unit" />
      <span id="fit-cores-unit">cores</span>
      <input id="fit-memory" className="fitbox__in" inputMode="decimal" autoComplete="off" placeholder="4" value={memory}
        onChange={(e) => update(cores, e.target.value.replace(/[^\d.,]/g, ""))} aria-label="Memory in GiB" />
      <span aria-hidden="true">GiB</span>
      {cores || memory ? (
        <button type="button" className="icon-button" aria-label="Clear the size" title="Clear the size" onClick={() => update("", "")}>
          <X size={16} aria-hidden="true" />
        </button>
      ) : null}
    </form>
  );
}

/** A VM to attach, from the address the old installation page and /deploy used. */
function readAttach(search: string): AttachTarget | null {
  const params = new URLSearchParams(search);
  const vmid = params.get("attach");
  const installation = params.get("installation");
  const host = params.get("host");
  if (!vmid || !/^\d+$/.test(vmid) || !installation || !host) return null;
  return { installation, host, vmid, name: attachName(params.get("name")) };
}

/** /deploy is the New machine dialog over Nodes now, with whatever it was asked to attach. */
export function DeployRedirect() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set("new", "machine");
  return <Navigate to={`${paths.nodes}?${params.toString()}`} replace />;
}
