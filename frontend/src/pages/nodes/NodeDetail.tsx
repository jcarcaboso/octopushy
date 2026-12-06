import { ArrowRight, ExternalLink, Eye, MoreHorizontal, Power, ShieldCheck, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useInstallation, useObserveInstallation, useTrustInstallation } from "../../api/queries";
import type { InstallationDetail } from "../../api/types";
import { Badge } from "../../components/Badge";
import { Bar } from "../../components/Bar";
import { DayStrip } from "../../components/DayStrip";
import { DefinitionSheet, ViewYamlButton } from "../../components/DefinitionSheet";
import { DeleteInstallationDialog } from "../../components/DeleteInstallation";
import { HostTable } from "../../components/HostTable";
import { IssueList } from "../../components/IssueList";
import { KeyValue } from "../../components/KeyValue";
import { KindTile, MachineTile } from "../../components/KindTile";
import { LabelList } from "../../components/LabelEditor";
import { Menu, MenuItem, MenuSeparator } from "../../components/Menu";
import { NewMachineButton, NewMachineDialog, type AttachTarget } from "../../components/NewMachine";
import { DetailSection, WhyBlock, WhyNote } from "../../components/panel/Section";
import { SidePanel } from "../../components/panel/SidePanel";
import { RelativeTime } from "../../components/RelativeTime";
import { SnippetAccessCard } from "../../components/SnippetAccess";
import { StateMark } from "../../components/StateMark";
import { ErrorMessage, Skeleton } from "../../components/States";
import { EmptyRow, Table } from "../../components/Table";
import { WakeDialog } from "../../components/WakeHost";
import { gib, GiB, takesMachines, upFor, type Want } from "../../lib/capacity";
import { humanize, plural } from "../../lib/format";
import { formatPercent, guestKind, nodeEndpoint, percentOf, proxmoxLink, runProblemStatuses, waitingStatus, type MachineEntry } from "../../lib/inventory";
import { observeBlockReasons } from "../../lib/observe";
import { paths } from "../../lib/paths";
import { runTitle } from "../../lib/runs";
import { useViewPrefs } from "../../lib/viewPrefs";
import { folderLink } from "../variables/folders";
import { machineMark } from "../machines/rows";
import { attachName, type NodeRow } from "./rows";

export type Mode = "panel" | "page";

/** Its state as a mark, in the word Nodes uses. */
export const NodeState = ({ row, variant }: { row: NodeRow; variant?: "plain" | "solid" | "quiet" }) => (
  <StateMark status={row.status} label={row.label} variant={variant ?? (row.attention ? "plain" : "quiet")} />
);

/** Where Proxmox's web interface is for the node, when the app knows its endpoint. */
const proxmoxUrl = (row: NodeRow) => nodeEndpoint(row.node);

/** The quiet line under its name: machines, and in Advanced its address and Proxmox version. */
export function NodeSub({ row }: { row: NodeRow }) {
  const { show } = useViewPrefs();
  const { installation } = row.node;
  return (
    <>
      <span>{plural(row.alloc.machines, "machine")}</span>
      {installation.managed ? null : <span>Observed only</span>}
      {show("tech") ? (
        <span className="mono">
          {installation.address}
          {installation.proxmoxVersion ? ` · Proxmox ${installation.proxmoxVersion}` : ""}
        </span>
      ) : null}
    </>
  );
}

/** New machine here, Open in Proxmox, Observe now, and a menu with Wake and Force delete server. */
export function NodeActions({ row, size, want }: { row: NodeRow; size: "small" | "page"; want?: Want | null }) {
  const observe = useObserveInstallation();
  const [dialog, setDialog] = useState<"wake" | "delete" | null>(null);
  const { installation, host } = row.node;
  const button = size === "small" ? "button button--small" : "button";
  const icon = size === "small" ? 15 : 16;
  const observing = installation.observing || observe.isPending;
  const url = proxmoxUrl(row);
  return (
    <>
      {takesMachines(row.node) ? <NewMachineButton node={row.node.key} size={want} small={size === "small"} label="New machine here" /> : null}
      {url ? (
        <a className={button} href={url} {...proxmoxLink(row.node)}>
          <ExternalLink size={icon} aria-hidden="true" />
          Open in Proxmox
        </a>
      ) : null}
      {size === "page" ? (
        <button type="button" className={button} disabled={observing} onClick={() => observe.mutate(installation.id)}>
          <Eye size={icon} aria-hidden="true" />
          {observing ? "Observing…" : "Observe now"}
        </button>
      ) : null}
      <Menu label={`More for ${host.name}`} trigger={<MoreHorizontal size={18} aria-hidden="true" />} className={size === "page" ? "icon-button icon-button--page" : undefined}>
        {size === "small" ? (
          <MenuItem icon={<Eye size={15} aria-hidden="true" />} disabled={observing} onSelect={() => observe.mutate(installation.id)}>
            {observing ? "Observing…" : "Observe now"}
          </MenuItem>
        ) : null}
        {row.wakeable ? (
          <MenuItem icon={<Power size={15} aria-hidden="true" />} onSelect={() => setDialog("wake")}>
            Wake {host.name}
          </MenuItem>
        ) : null}
        {row.wakeable || size === "small" ? <MenuSeparator /> : null}
        <MenuItem icon={<Trash2 size={15} aria-hidden="true" />} danger onSelect={() => setDialog("delete")}>
          Force delete server
        </MenuItem>
      </Menu>
      {observe.error ? (
        <div className="actions-error">
          <ErrorMessage error={observe.error} />
        </div>
      ) : null}
      {dialog === "wake" ? <WakeDialog installationId={installation.id} host={host} onClose={() => setDialog(null)} /> : null}
      {dialog === "delete" ? <DeleteInstallationDialog installation={installation} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

/** Asks for trust while the installation declares an endpoint its credentials were never sent to. */
function TrustBlock({ row }: { row: NodeRow }) {
  const trust = useTrustInstallation();
  const { installation } = row.node;
  const { endpoints, untrusted, trustedAt, managementChanged } = installation.trust;
  if (!installation.valid || untrusted.length === 0) return null;
  return (
    <div id="trust">
      <WhyBlock
        status="awaiting-approval"
        word={managementChanged ? "Now asks to be managed" : trustedAt ? "New Proxmox endpoint" : "New Proxmox installation"}
        say={
          <>
            {managementChanged
              ? "It was trusted while it was observed only. Now that it asks to be managed, plans, applies, and observations wait"
              : installation.managed
                ? "Plans, applies, and observations wait"
                : "Observations wait"}{" "}
            until you trust{" "}
            {untrusted.map((endpoint, i) => (
              <span key={endpoint}>
                {i > 0 ? ", " : null}
                <span className="mono break">{endpoint}</span>
              </span>
            ))}
            . Its Proxmox credentials are sent only to trusted endpoints; later commits need no trust unless an endpoint changes.
          </>
        }
        actions={
          <button type="button" className="button button--small button--ink" disabled={trust.isPending} onClick={() => trust.mutate({ id: installation.id, endpoints })}>
            <ShieldCheck size={15} aria-hidden="true" />
            {trust.isPending ? "Trusting…" : "Trust installation"}
          </button>
        }
      />
      <ErrorMessage error={trust.error} />
    </div>
  );
}

/**
 * Why it is not fine, first: offline with Wake, an endpoint to trust, a definition that does not validate, an
 * observation that failed or waits; then a quiet note when Octopushy only observes it.
 */
export function NodeWhy({ row, mode }: { row: NodeRow; mode: Mode }) {
  const [waking, setWaking] = useState(false);
  const { installation, host } = row.node;
  const blocks: ReactNode[] = [];
  if (row.offline) {
    blocks.push(
      <WhyBlock
        key="offline"
        status="offline"
        meta={row.since ? <>since <RelativeTime value={row.since} /></> : row.lastSeen ? <>last seen <RelativeTime value={row.lastSeen} /></> : undefined}
        say={row.cause}
        actions={
          row.wakeable ? (
            <button type="button" className="button button--small button--ink" onClick={() => setWaking(true)}>
              <Power size={15} aria-hidden="true" />
              Wake
            </button>
          ) : undefined
        }
      />,
    );
  }
  blocks.push(<TrustBlock key="trust" row={row} />);
  if (!installation.valid) {
    blocks.push(
      <WhyBlock
        key="invalid"
        status="invalid"
        say="Its installation.yaml does not validate, so nothing on it is planned or applied until it is fixed."
        actions={
          mode === "panel" ? (
            <Link className="button button--small button--ink" to={`${paths.node(row.id)}#issues`}>
              See the issues
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          ) : undefined
        }
      />,
    );
  }
  if (installation.observeError && !row.offline) {
    const blocked = installation.observeBlockReason === observeBlockReasons.credentials;
    blocks.push(
      <WhyBlock
        key="observe"
        status={blocked ? "blocked" : "degraded"}
        word={blocked ? "Observing is blocked" : "The last observation failed"}
        meta={installation.observeErrorAt ? <RelativeTime value={installation.observeErrorAt} /> : undefined}
        say={installation.observeError}
        actions={
          blocked ? (
            <Link to={paths.vault} className="button button--small button--ink">
              Open Vault
            </Link>
          ) : undefined
        }
      />,
    );
  }
  if (installation.observeWaiting) {
    blocks.push(
      <WhyNote key="waiting" status="waiting">
        {installation.observeWaiting}
      </WhyNote>,
    );
  }
  if (!installation.managed) {
    blocks.push(
      <WhyNote key="observed" status="unmanaged" word="Observed only">
        This installation sets <span className="mono">manage: false</span>. Octopushy observes its hosts and VMs and changes nothing here: it defines
        no machines or services, starts no runs, and sends its Proxmox token only to observations.
      </WhyNote>,
    );
  }
  return (
    <>
      {blocks}
      {waking ? <WakeDialog installationId={installation.id} host={host} onClose={() => setWaking(false)} /> : null}
    </>
  );
}

/** CPU and memory in use now, and the cores and memory its machines were given, with the slice a new machine would add. */
export function NodeMeters({ row, want }: { row: NodeRow; want?: Want | null }) {
  const { host } = row.node;
  const a = row.alloc;
  const cell = (label: string, big: ReactNode, small: string, bar: ReactNode, foot?: ReactNode) => (
    <div className="nmeter">
      <div className="nmeter__label">{label}</div>
      <div className="nmeter__big">
        {big}
        <small>{small}</small>
      </div>
      {bar}
      {foot ? <div className="nmeter__foot">{foot}</div> : null}
    </div>
  );
  const online = !row.offline && host.cpu !== null;
  const coresOver = host.maxCpu !== null ? a.cores - host.maxCpu : 0;
  const memoryOver = host.maxMemoryBytes !== null ? a.memoryBytes - host.maxMemoryBytes : 0;
  return (
    <section className="psec" aria-label="CPU and memory">
      <div className="nmeters">
        {online ? cell("CPU now", Math.round(host.cpu! * 100), "%", <Bar used={host.cpu!} total={1} hue="node" />, host.maxCpu !== null ? plural(host.maxCpu, "core") : undefined) : null}
        {online && host.memoryBytes !== null && host.maxMemoryBytes !== null
          ? cell("Memory now", gib(host.memoryBytes), ` of ${gib(host.maxMemoryBytes)} GiB`, <Bar used={host.memoryBytes} total={host.maxMemoryBytes} hue="node" />)
          : null}
        {host.maxCpu !== null
          ? cell("Cores allocated", a.cores, ` of ${host.maxCpu}`, <Bar used={a.cores} total={host.maxCpu} add={want?.cores} soft />,
              coresOver > 0 ? <span className="over">{coresOver} over</span> : `${host.maxCpu - a.cores} free`)
          : null}
        {host.maxMemoryBytes !== null
          ? cell("Memory allocated", gib(a.memoryBytes), ` of ${gib(host.maxMemoryBytes)} GiB`,
              <Bar used={a.memoryBytes} total={host.maxMemoryBytes} add={want ? want.memoryGiB * GiB : 0} />,
              memoryOver > 0 ? <span className="over">{gib(memoryOver)} GiB over</span> : `${gib(host.maxMemoryBytes - a.memoryBytes)} GiB free`)
          : null}
      </div>
      {host.maxCpu === null && host.maxMemoryBytes === null ? <p className="muted small">Proxmox has not reported its cores and memory yet.</p> : null}
      {a.unsized > 0 ? <p className="muted small">{plural(a.unsized, "machine")} not counted: Proxmox reports no size for {a.unsized === 1 ? "it" : "them"} yet.</p> : null}
    </section>
  );
}

const sizeText = (cores: number | null, memory: number | null) =>
  [cores !== null ? plural(cores, "core") : null, memory !== null ? `${gib(memory)} GiB` : null].filter(Boolean).join(" · ");

/** The run a machine's state comes from, when it waits for approval or failed: the old installation page linked it. */
function runOf(machine: MachineEntry) {
  const { guest } = machine;
  if (guest.activeRun?.status === waitingStatus) return guest.activeRun;
  if (runProblemStatuses.includes(guest.status)) return [guest.activeRun, guest.lastRun].find((r) => r?.status === guest.status) ?? guest.lastRun;
  return null;
}

/** Its machines, each opening its panel; the ones it does not manage after them, with Attach for a VM. */
export function NodeMachines({ row }: { row: NodeRow }) {
  const { show } = useViewPrefs();
  const [attach, setAttach] = useState<AttachTarget | null>(null);
  const { node } = row;
  const { installation } = node;
  const others = show("unmanaged") ? node.unmanaged : [];
  const canAttach = installation.managed && installation.valid;
  if (node.machines.length === 0 && others.length === 0) {
    return (
      <DetailSection title="Machines" count={0}>
        <p className="muted small">{node.unmanaged.length > 0 ? `No managed machines; ${plural(node.unmanaged.length, "other")} in Proxmox.` : "No machines yet."}</p>
      </DetailSection>
    );
  }
  return (
    <DetailSection title="Machines" count={node.machines.length}>
      <ul className="prows" aria-label={`Machines on ${node.host.name}`}>
        {node.machines.map((m) => {
          const run = runOf(m);
          const mark = machineMark(m, node);
          return (
            <li key={m.key} className="prow prow--machine">
              <span aria-hidden="true">
                <MachineTile type={m.guest.type} kind={guestKind(m.guest)} size="s" />
              </span>
              <span className="prow__main">
                <Link className="prow__title" to={paths.machinePeek(m.guest.id)}>
                  {m.guest.name}
                </Link>
              </span>
              <span className="prow__end">{sizeText(m.guest.observed?.maxCpu ?? null, m.guest.observed?.maxMemoryBytes ?? null)}</span>
              <StateMark status={mark.status} label={mark.label} variant={mark.attention ? "plain" : "quiet"} />
              {run ? (
                <Link className="psec__link" to={paths.run(run.id)} aria-label={`Open ${runTitle(run)} #${run.number} of ${m.guest.name}`}>
                  #{run.number}
                </Link>
              ) : null}
            </li>
          );
        })}
        {others.map((u) => (
          <li key={u.key} className="prow prow--machine prow--other">
            <span aria-hidden="true">
              <MachineTile kind={u.guest.kind} size="s" />
            </span>
            <span className="prow__main">
              <span className="prow__title">{u.guest.name ?? `VMID ${u.guest.vmid}`}</span>
            </span>
            <span className="prow__end">{sizeText(u.guest.maxCpu, u.guest.maxMemoryBytes)}</span>
            {u.guest.template ? (
              <StateMark status="unmanaged" label="Template" variant="quiet" />
            ) : (
              <StateMark status={u.guest.status === "stopped" ? "stopped" : "unmanaged"} variant="quiet" />
            )}
            {canAttach && u.guest.kind === "qemu" && !u.guest.template && u.guest.host ? (
              <button type="button" className="button button--small" title="Manage this VM's setup and services, without Octopushy ever replacing or deleting it."
                onClick={() => setAttach({ installation: installation.address, host: u.guest.host!, vmid: String(u.guest.vmid), name: attachName(u.guest.name) })}>
                Attach
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {!show("unmanaged") && node.unmanaged.length > 0 ? <p className="muted small">{plural(node.unmanaged.length, "other")} in Proxmox, shown in Advanced.</p> : null}
      {attach ? <NewMachineDialog attach={attach} onClose={() => setAttach(null)} /> : null}
    </DetailSection>
  );
}

/** Up for, 30 days and the check's latency, and the 30-day strip. */
export function NodeUptime({ row }: { row: NodeRow }) {
  const { show } = useViewPrefs();
  const { node } = row;
  const month = percentOf(node.checks, "month");
  const latency = node.checks.find((c) => c.elapsedMs !== null)?.elapsedMs ?? null;
  return (
    <DetailSection title="Uptime">
      <KeyValue
        columns={3}
        items={[
          { term: "Up for", value: row.offline ? "Not running" : (upFor(node.host.uptimeSeconds) ?? "—") },
          ...(show("uptime") && month !== null ? [{ term: "30 days", value: formatPercent(month) }] : []),
          ...(show("tech") ? [{ term: "Check", value: latency !== null ? `${latency} ms` : "No answer" }] : []),
        ]}
      />
      {show("uptime") && node.checks.length > 0 ? (
        <div className="psec__strip">
          <DayStrip label={`Uptime of ${node.host.name}`} checks={node.checks} />
        </div>
      ) : null}
    </DetailSection>
  );
}

/** Advanced: how Octopushy reaches it, what it trusts, the token and Proxmox's version. */
function Connection({ row, detail, mode }: { row: NodeRow; detail: InstallationDetail | undefined; mode: Mode }) {
  const { installation } = row.node;
  if (!detail) return <Skeleton height={120} />;
  return (
    <DetailSection
      title="Connection"
      advanced
      end={mode === "panel" && detail.definitionText !== null ? <ViewYamlButton small file={detail.definitionFile} text={detail.definitionText} issues={detail.issues} /> : undefined}
    >
      <KeyValue
        items={[
          { term: "Type", value: installation.type ? humanize(installation.type) : "—" },
          { term: "Management", value: installation.managed ? "Managed" : <Badge tone="info">Observed only</Badge> },
          { term: "Endpoint", value: <span className="mono break">{installation.endpoint ?? "—"}</span> },
          {
            term: "Trust",
            value: installation.trust.trustedAt ? (
              <>
                {installation.trust.managementChanged ? (
                  <Badge tone="warning">Trusted as observed only</Badge>
                ) : installation.trust.untrusted.length > 0 ? (
                  <Badge tone="warning">New endpoint</Badge>
                ) : (
                  <Badge tone="success">Trusted</Badge>
                )}{" "}
                by {installation.trust.trustedBy} · <RelativeTime value={installation.trust.trustedAt} />
              </>
            ) : (
              <Badge tone="warning">Not trusted</Badge>
            ),
          },
          { term: "TLS", value: detail.verifyTls === null ? "—" : detail.verifyTls ? "Verified" : <Badge tone="warning">Not verified</Badge> },
          {
            term: "Token",
            value: detail.tokenKey ? (
              <Link to={folderLink(detail.tokenKey)} className="mono">
                {detail.tokenKey}
              </Link>
            ) : (
              "—"
            ),
          },
          { term: "Proxmox VE", value: installation.proxmoxVersion ?? <span className="muted">Not observed yet</span> },
          { term: "Cluster", value: detail.clusterName ?? <span className="muted">—</span> },
          { term: "Observed", value: installation.observedAt ? <RelativeTime value={installation.observedAt} /> : <span className="muted">Not observed yet</span> },
          { term: "Concurrency limit", value: row.node.host.concurrentOperations ?? <span className="muted">None</span> },
        ]}
      />
    </DetailSection>
  );
}

/** Everything Proxmox reports on the installation, managed or not: the old installation page's table, on the page in Advanced. */
function ObservedTable({ row, detail }: { row: NodeRow; detail: InstallationDetail }) {
  const [attach, setAttach] = useState<AttachTarget | null>(null);
  const { installation } = row.node;
  const vms = detail.observedGuests;
  const attachTo = installation.managed && installation.valid ? installation.address : null;
  return (
    <DetailSection title="Observed in Proxmox" count={vms.length || null} advanced>
      <div id="observed">
        <Table label="Observed guests" className="table--observed">
          <thead>
            <tr>
              <th scope="col">VMID</th>
              <th scope="col">Name</th>
              <th scope="col">Kind</th>
              <th scope="col">Host</th>
              <th scope="col">Power</th>
              <th scope="col">Tags</th>
              <th scope="col">Managed by</th>
            </tr>
          </thead>
          <tbody>
            {vms.length === 0 ? (
              <EmptyRow colSpan={7}>
                {installation.observedAt ? "Proxmox reported no VMs or containers." : "Not observed yet. Observe the installation to list its VMs and containers."}
              </EmptyRow>
            ) : null}
            {vms.map((vm) => (
              <tr key={String(vm.vmid)}>
                <td className="num">{vm.vmid}</td>
                <td className="mono">
                  {vm.name ?? <span className="muted">—</span>}
                  {vm.template ? (
                    <>
                      {" "}
                      <Badge tone="neutral">Template</Badge>
                    </>
                  ) : null}
                </td>
                <td>{vm.kind === "lxc" ? "Container" : vm.kind === "qemu" ? "VM" : (vm.kind ?? <span className="muted">—</span>)}</td>
                <td className="mono">{vm.host ?? "—"}</td>
                <td>{vm.status ?? <span className="muted">—</span>}</td>
                <td>
                  <LabelList labels={vm.tags} empty="" />
                </td>
                <td>
                  {vm.managedById ? (
                    <Link to={paths.machinePeek(vm.managedById)} className="mono">
                      {vm.managedBy}
                    </Link>
                  ) : vm.template ? (
                    <span className="muted">Template</span>
                  ) : (
                    <span className="inline-group">
                      <Badge tone="neutral">Unmanaged</Badge>
                      {attachTo && vm.kind === "qemu" && vm.host ? (
                        <button type="button" className="button button--small" title="Manage this VM's setup and services, without Octopushy ever replacing or deleting it."
                          onClick={() => setAttach({ installation: attachTo, host: vm.host!, vmid: String(vm.vmid), name: attachName(vm.name) })}>
                          Attach
                        </button>
                      ) : null}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {attach ? <NewMachineDialog attach={attach} onClose={() => setAttach(null)} /> : null}
    </DetailSection>
  );
}

/**
 * A node's sections in Deck's order: why it is not fine, CPU and memory used and allocated, its machines, uptime.
 * Advanced adds the connection, the hosts when there are several, snippet uploads and (on the page) everything
 * Proxmox reports and the definition. Issues show whenever there are any.
 */
export function NodeSections({ row, mode, want }: { row: NodeRow; mode: Mode; want?: Want | null }) {
  const { advanced } = useViewPrefs();
  const installation = useInstallation(row.node.installation.id);
  const detail = installation.data;
  const hosts = row.node.installation.hosts;
  const main: ReactNode[] = [
    <NodeWhy key="why" row={row} mode={mode} />,
    <NodeMeters key="meters" row={row} want={want} />,
    <NodeMachines key="machines" row={row} />,
    detail && detail.issues.length > 0 ? (
      <DetailSection key="issues" title="Issues" count={detail.issues.length}>
        <div id="issues">
          <IssueList issues={detail.issues} />
        </div>
      </DetailSection>
    ) : null,
    advanced && mode === "page" && detail ? <ObservedTable key="observed" row={row} detail={detail} /> : null,
    advanced && mode === "page" && detail ? (
      <DefinitionSheet key="sheet" file={detail.definitionFile} text={detail.definitionText} kind="installation" issues={detail.issues} />
    ) : null,
  ];
  const side: ReactNode[] = [
    <NodeUptime key="uptime" row={row} />,
    hosts.length > 1 || (hosts.length === 1 && !hosts[0]!.declared) ? (
      <DetailSection key="hosts" title="Hosts" count={hosts.length}>
        <HostTable hosts={hosts} label="Hosts" installationId={row.node.installation.id} observeFailed={row.node.installation.observeError !== null} />
      </DetailSection>
    ) : null,
    advanced ? <Connection key="conn" row={row} detail={detail} mode={mode} /> : null,
    advanced && detail?.snippets ? <SnippetAccessCard key="snippets" id={row.node.installation.id} snippets={detail.snippets} /> : null,
  ];
  if (mode === "panel") {
    return (
      <>
        {installation.error && !detail ? <ErrorMessage error={installation.error} title="The node's detail could not be loaded" /> : null}
        {main}
        {side}
      </>
    );
  }
  return (
    <div className="detail">
      <div className="detail__col">{main}</div>
      <div className="detail__col">{side}</div>
    </div>
  );
}

/** A node's side panel on Nodes. */
export function NodePanel({ row, want }: { row: NodeRow; want?: Want | null }) {
  return (
    <SidePanel
      title={row.name}
      tile={<KindTile kind="node" size="l" />}
      state={<NodeState row={row} />}
      sub={<NodeSub row={row} />}
      actions={<NodeActions row={row} size="small" want={want} />}
    >
      <NodeSections row={row} mode="panel" want={want} />
    </SidePanel>
  );
}
