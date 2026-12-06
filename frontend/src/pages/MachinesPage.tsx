import { Link } from "react-router";
import { DayStrip } from "../components/DayStrip";
import { MachineTile } from "../components/KindTile";
import { NewMachineButton } from "../components/NewMachine";
import { DataList, FilterChip, Filters, FilterSelect, ListHead, RowLink, useListUrl, type Column, type SortState } from "../components/list";
import { StateMark } from "../components/StateMark";
import { statusStyle } from "../components/status";
import { ErrorMessage, PageSkeleton } from "../components/States";
import { formatPercent } from "../lib/inventory";
import { paths } from "../lib/paths";
import { useViewPrefs } from "../lib/viewPrefs";
import { MachineMenu, MachinePanel, UnmanagedPanel } from "./machines/MachineDetail";
import { kindText, machineRank, sizeText, type MachineRow } from "./machines/rows";
import { useMachineRows } from "./machines/useMachines";
import { nodeId } from "../lib/capacity";

const defaultSort: SortState = { by: "state", desc: false };
const kinds = [
  ["all", "VMs and containers"],
  ["vm", "VMs"],
  ["container", "Containers"],
] as const;
type KindFilter = (typeof kinds)[number][0];

/** Every machine on every node, worst first: its tile, name and cause, state, node, size and services; Advanced adds the technical columns. */
export function MachinesPage() {
  const { rows, loaded, isPending, error } = useMachineRows();
  const { advanced, show } = useViewPrefs();
  const list = useListUrl(defaultSort);

  const attention = list.get("show") === "attention";
  const nodeNames = [...new Set(rows.map((r) => r.node.host.name))].sort();
  const node = nodeNames.includes(list.get("node") ?? "") ? list.get("node")! : "all";
  // The kind filter is Advanced's; Simple ignores one left in the address.
  const kind: KindFilter = advanced ? ((kinds.find(([v]) => v === list.get("kind"))?.[0] ?? "all") as KindFilter) : "all";

  const columns: Column<MachineRow>[] = [
    {
      id: "name",
      label: "Machine",
      width: "minmax(160px, 1.6fr)",
      sort: (r) => [r.name, r.node.host.name],
      cell: (r) => (
        <div className="namecell" data-unmanaged={r.guest ? undefined : ""}>
          <MachineTile type={r.guest?.type} kind={r.observed?.kind} size="m" plain={!r.guest} />
          <div className="namecell__main">
            <RowLink>{r.name}</RowLink>
            {r.cause ? <div className="row__sub">{r.cause}</div> : null}
          </div>
        </div>
      ),
    },
    {
      id: "state",
      label: "State",
      width: "minmax(128px, 0.8fr)",
      key: true,
      phone: "keep",
      sort: (r) => [machineRank(r), r.name],
      cell: (r) => <StateMark status={r.state} label={r.stateLabel} variant={r.attention || r.state === "running" ? "plain" : "quiet"} />,
    },
    {
      id: "node",
      label: "Node",
      width: "minmax(72px, 0.5fr)",
      key: true,
      phone: "fold",
      sort: (r) => [r.node.host.name, r.name],
      cell: (r) => (
        <Link className="cell-dim cell-link" to={paths.nodePeek(nodeId(r.node))}>
          {r.node.host.name}
        </Link>
      ),
    },
    {
      id: "size",
      label: "Size",
      width: "112px",
      sort: (r) => [r.memoryBytes ?? 0, r.cores ?? 0],
      cell: (r) => <span className="cell-dim">{sizeText(r.cores, r.memoryBytes) ?? ""}</span>,
    },
    {
      id: "services",
      label: "Services",
      width: "64px",
      sort: (r) => r.services.length,
      cell: (r) =>
        r.services.length > 0 ? (
          <span className="cell-dim mcount">
            <span>{r.services.length}</span>
            {r.worst ? (
              <StateMark status={r.worst.state} label={`${r.worst.service.name}: ${r.worst.stateLabel ?? statusStyle(r.worst.state).word}`} iconOnly />
            ) : null}
          </span>
        ) : null,
    },
    {
      // The tile already says VM or container, as a screen or a cube with its name.
      id: "vmid",
      label: "VMID",
      width: "56px",
      when: "tech",
      sort: (r) => r.vmid ?? 0,
      cell: (r) => <span className="cell-dim" title={kindText(r)}>{r.vmid ?? ""}</span>,
    },
    {
      id: "address",
      label: "Address",
      width: "minmax(96px, 0.7fr)",
      when: "tech",
      sort: (r) => r.guest?.accessAddress ?? "",
      cell: (r) => <span className="cell-dim">{r.guest?.accessAddress ?? ""}</span>,
    },
    {
      id: "workflow",
      label: "Workflow",
      width: "minmax(104px, 0.8fr)",
      when: "tech",
      wideOnly: true,
      sort: (r) => r.guest?.workflow?.resolved ?? r.guest?.workflow?.reference ?? "",
      cell: (r) => <span className="cell-dim">{r.guest?.workflow?.resolved ?? r.guest?.workflow?.reference ?? ""}</span>,
    },
    {
      id: "uptime",
      label: "30 days",
      width: "120px",
      when: "uptime",
      wideOnly: true,
      sort: (r) => r.month,
      cell: (r) =>
        r.entry && r.entry.checks.length > 0 ? (
          <div className="cell-strip">
            <DayStrip label={`Uptime of ${r.name}`} checks={r.entry.checks} />
            <span className="cell-dim">{formatPercent(r.month)}</span>
          </div>
        ) : null,
    },
    {
      id: "ctl",
      label: "",
      name: "Actions",
      width: "40px",
      key: true,
      end: true,
      cell: (r) => <div className="row-ctl">{r.guest ? <MachineMenu guest={r.guest} row={r} mode="row" /> : <span className="ctl-gap" aria-hidden="true" />}</div>,
    },
  ];

  if (isPending) return <PageSkeleton rows={4} />;
  if (!loaded) return <ErrorMessage error={error} title="The machines could not be loaded" />;

  const mine = rows.filter((r) => r.guest || show("unmanaged"));
  const scoped = mine.filter((r) => (node === "all" || r.node.host.name === node) && (kind === "all" || (kind === "vm") === (r.noun === "VM")));
  const need = scoped.filter((r) => r.attention);
  const shown = attention ? need : scoped;

  return (
    <div className="list-page">
      <ListHead
        kind="machine"
        title="Machines"
        count={mine.length}
        actions={
          <NewMachineButton primary />
        }
      />
      {error ? <ErrorMessage error={error} title="Showing the last data; refreshing failed" /> : null}
      <Filters>
        <FilterChip pressed={!attention} count={scoped.length} onClick={() => list.set("show", null)}>
          All
        </FilterChip>
        <FilterChip pressed={attention} count={need.length} onClick={() => list.set("show", attention ? null : "attention")}>
          Needs attention
        </FilterChip>
        {nodeNames.length > 1 ? (
          <FilterSelect
            label="Node"
            value={node}
            options={[["all", "All nodes"], ...nodeNames.map((n) => [n, n] as const)]}
            idle="all"
            onChange={(v) => list.set("node", v === "all" ? null : v)}
          />
        ) : null}
        {advanced ? <FilterSelect label="Kind" value={kind} options={kinds} idle="all" onChange={(v) => list.set("kind", v === "all" ? null : v)} /> : null}
      </Filters>
      <DataList
        label="Machines"
        rows={shown}
        columns={columns}
        rowId={(r) => r.id}
        list={list}
        empty={attention ? "Nothing needs attention" : "No machines yet. A machine is a folder under a node's guests/ in the lab repository."}
        panel={(r) => (r.guest ? <MachinePanel row={r} /> : <UnmanagedPanel row={r} />)}
        lookup={(id) => rows.find((r) => r.id === id)}
        pageHref={(r) => (r.guest ? paths.machine(r.id) : null)}
      />
    </div>
  );
}
