import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useVariables } from "../api/queries";
import { KeyControl } from "../components/credentials/KeyControl";
import { DayStrip } from "../components/DayStrip";
import { DataList, FilterChip, Filters, FilterSelect, ListHead, RowLink, useListUrl, type Column, type SortState } from "../components/list";
import { ServiceIcon } from "../components/ServiceIcon";
import { StateMark } from "../components/StateMark";
import { ErrorMessage, PageSkeleton } from "../components/States";
import { credentialsByUser } from "../lib/credentials";
import { formatPercent } from "../lib/inventory";
import { paths } from "../lib/paths";
import { useViewPrefs } from "../lib/viewPrefs";
import { ServicePanel } from "./services/ServiceDetail";
import { ServiceMenu } from "./services/ServiceMenu";
import { stateRank, tucked, type ServiceRow } from "./services/rows";
import { useServiceRows } from "./services/useServiceRows";

const defaultSort: SortState = { by: "state", desc: false };
type Grouping = "none" | "domain" | "machine";
const groupings = [
  ["domain", "By domain"],
  ["machine", "By machine"],
  ["none", "Not grouped"],
] as const;
/** How the list opens, and so what the address leaves out. */
const defaultGrouping: Grouping = "domain";

/** Groups by name, with "No link" and "No domain" last. */
const groupOrder = (a: string, b: string) => {
  const last = (x: string) => (x === "No link" ? 2 : x === "No domain" ? 1 : 0);
  return last(a) - last(b) || a.localeCompare(b);
};

/** Every service under its domain, worst first: its logo, name and cause, state, machine, and at the right its link, key and menu. */
export function ServicesPage() {
  const { rows, loaded, isPending, error } = useServiceRows();
  const variables = useVariables();
  const { show } = useViewPrefs();
  const list = useListUrl(defaultSort);
  // Simple tucks fine services without a link behind one line; this page can unfold them until it is left.
  const [unfolded, setUnfolded] = useState(false);
  const byUser = useMemo(() => credentialsByUser(variables.data), [variables.data]);

  const attention = list.get("show") === "attention";
  const grouping: Grouping = groupings.find(([v]) => v === list.get("group"))?.[0] ?? defaultGrouping;

  const columns: Column<ServiceRow>[] = [
    {
      id: "name",
      label: "Service",
      width: "minmax(160px, 1.7fr)",
      sort: (r) => [r.service.name, r.machine.name],
      cell: (r) => (
        <div className="namecell">
          <ServiceIcon service={r.service} size="m" />
          <div className="namecell__main">
            <RowLink>{r.service.name}</RowLink>
            {r.cause ? <div className="row__sub">{r.cause}</div> : null}
          </div>
        </div>
      ),
    },
    {
      id: "state",
      label: "State",
      width: "minmax(150px, 0.9fr)",
      key: true,
      phone: "keep",
      sort: (r) => [stateRank(r.state), r.service.name],
      cell: (r) => <StateMark status={r.state} label={r.stateLabel} variant={r.attention || r.state === "running" ? "plain" : "quiet"} />,
    },
    {
      id: "machine",
      label: "Machine",
      width: "minmax(84px, 0.7fr)",
      phone: "fold",
      sort: (r) => [r.machine.name, r.service.name],
      cell: (r) => (
        <Link className="cell-dim cell-link" to={paths.machine(r.machine.id)}>
          {r.machine.name}
        </Link>
      ),
    },
    {
      id: "workflow",
      label: "Workflow",
      width: "minmax(96px, 0.8fr)",
      when: "tech",
      sort: (r) => r.service.workflow?.resolved ?? r.service.workflow?.reference,
      cell: (r) => <span className="cell-dim mono">{r.service.workflow?.resolved ?? r.service.workflow?.reference ?? ""}</span>,
    },
    {
      id: "latency",
      label: "Latency",
      width: "64px",
      when: "tech",
      end: true,
      sort: (r) => r.latency,
      cell: (r) => <span className="cell-dim">{r.latency !== null ? `${r.latency} ms` : ""}</span>,
    },
    {
      id: "uptime",
      wideOnly: true,
      label: "30 days",
      width: "140px",
      when: "uptime",
      sort: (r) => r.month,
      cell: (r) =>
        r.entry.checks.length > 0 ? (
          <div className="cell-strip">
            <DayStrip label={`Uptime of ${r.service.name}`} checks={r.entry.checks} />
            <span className="cell-dim">{formatPercent(r.month)}</span>
          </div>
        ) : null,
    },
    {
      id: "link",
      wideOnly: true,
      label: "Link",
      width: "minmax(96px, 1fr)",
      when: "advanced",
      sort: (r) => r.host,
      cell: (r) => <span className="cell-dim">{r.host ?? ""}</span>,
    },
    {
      id: "node",
      wideOnly: true,
      label: "Node",
      width: "80px",
      when: "advanced",
      sort: (r) => r.node.host.name,
      cell: (r) => <span className="cell-dim">{r.node.host.name}</span>,
    },
    {
      id: "ctl",
      label: "",
      name: "Actions",
      width: "104px",
      key: true,
      end: true,
      cell: (r) => (
        <div className="row-ctl">
          {r.opens ? (
            <a className="icon-button" href={r.link!} target="_blank" rel="noreferrer" aria-label={`Open ${r.host}`} title={`Open ${r.host}`}>
              <ArrowUpRight size={17} aria-hidden="true" />
            </a>
          ) : (
            <span className="ctl-gap" aria-hidden="true" />
          )}
          <KeyControl credentials={byUser.get(r.service.address) ?? []} name={r.service.name} />
          <ServiceMenu service={r.service} row />
        </div>
      ),
    },
  ];

  if (isPending) return <PageSkeleton rows={4} />;
  if (!loaded) return <ErrorMessage error={error} title="The services could not be loaded" />;

  const need = rows.filter((r) => r.attention);
  const open = show("nolink") || unfolded;
  const shown = attention ? need : open ? rows : rows.filter((r) => !tucked(r));
  const hidden = attention ? 0 : rows.length - shown.length;

  return (
    <div className="list-page">
      <ListHead kind="service" title="Services" count={rows.length} />
      {error ? <ErrorMessage error={error} title="Showing the last data; refreshing failed" /> : null}
      <Filters>
        <FilterChip pressed={!attention} count={rows.length} onClick={() => list.set("show", null)}>
          All
        </FilterChip>
        <FilterChip pressed={attention} count={need.length} onClick={() => list.set("show", attention ? null : "attention")}>
          Needs attention
        </FilterChip>
        <FilterSelect label="Group" value={grouping} options={groupings} idle={defaultGrouping} onChange={(v) => list.set("group", v === defaultGrouping ? null : v)} />
      </Filters>
      <DataList
        label="Services"
        rows={shown}
        columns={columns}
        rowId={(r) => r.id}
        list={list}
        groupBy={grouping === "domain" ? (r) => r.domain : grouping === "machine" ? (r) => r.machine.name : undefined}
        groupOrder={groupOrder}
        empty={attention ? "Nothing needs attention" : "No services yet. A service is a folder under a machine's services/ in the lab repository."}
        panel={(r) => <ServicePanel row={r} />}
        lookup={(id) => rows.find((r) => r.id === id)}
        pageHref={(r) => paths.service(r.id)}
        footer={
          hidden > 0 ? (
            <button type="button" className="morelink" onClick={() => setUnfolded(true)}>
              {hidden} more without a link
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          ) : null
        }
      />
    </div>
  );
}
