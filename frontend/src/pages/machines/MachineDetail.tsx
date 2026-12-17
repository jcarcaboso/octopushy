import { ArrowRight, ArrowUpRight, CalendarClock, ChevronRight, Ellipsis, FilePen, Maximize2, Pencil, Play } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { errorMessage } from "../../api/client";
import { useAttachGuest, useGuest, usePlanGuest, useVariables } from "../../api/queries";
import type { GuestConfiguration, GuestDetail, GuestSummary } from "../../api/types";
import { RecentChanges } from "../../components/ChangeActions";
import { JsonBlock } from "../../components/CodeBlock";
import { CredentialList } from "../../components/credentials/CredentialList";
import { DayStrip } from "../../components/DayStrip";
import { DefinitionSheet, ViewYamlButton } from "../../components/DefinitionSheet";
import { DetachGuest } from "../../components/DetachGuest";
import { FollowedSecretRow } from "../../components/GuestConfiguration";
import { IssueList } from "../../components/IssueList";
import { KindTile, MachineTile } from "../../components/KindTile";
import { KeyValue } from "../../components/KeyValue";
import { LabelList } from "../../components/LabelEditor";
import { ManagedAccessDetails } from "../../components/ManagedAccess";
import { ManagedHostKeyDetails } from "../../components/ManagedHostKey";
import { Menu, MenuItem, MenuLink } from "../../components/Menu";
import { Commit } from "../../components/Mono";
import { RunRows } from "../../components/panel/RunRows";
import { DetailSection, WhyBlock, WhyNote } from "../../components/panel/Section";
import { SidePanel } from "../../components/panel/SidePanel";
import { useRunFailure } from "../../components/panel/useRunFailure";
import { PolicyView } from "../../components/PolicyView";
import { RelativeTime } from "../../components/RelativeTime";
import { ServiceIcon } from "../../components/ServiceIcon";
import { StateMark } from "../../components/StateMark";
import { ErrorMessage, Skeleton } from "../../components/States";
import { MachineActionDialog } from "../../components/topbar/actions";
import { WorkflowLabel } from "../../components/WorkflowLabel";
import { credentialsOf } from "../../lib/credentials";
import { readDefinition, type DefinitionField, type DefinitionSection } from "../../lib/definition";
import { humanize, machineNoun } from "../../lib/format";
import { busyStatuses, formatPercent, guestKind, nodeEndpoint, opensInBrowser, percentOf, proxmoxGuestUrl, proxmoxLink, runProblemStatuses } from "../../lib/inventory";
import { machineCanTakeAction } from "../../lib/commands";
import { paths } from "../../lib/paths";
import { runTitle } from "../../lib/runs";
import { formatClock, formatUptime } from "../../lib/time";
import { useViewPrefs } from "../../lib/viewPrefs";
import { WaitingRun } from "../run/WaitingRun";
import { ChangeItems } from "../services/ServiceMenu";
import { MachineDisk } from "./MachineDisk";
import { kindText, sizeText, type MachineRow } from "./rows";
import { shownState, useMachineModel, type MachineModel } from "./useMachines";
import { nodeId } from "../../lib/capacity";

type Mode = "panel" | "page";
type Action = GuestConfiguration["actions"][number];


const noun = (guest: GuestSummary) => machineNoun(guest.type, guest.observed?.kind);

/** Octopushy changes this machine: not retired, detached, attached or waiting to be removed. */
const changeable = (guest: GuestSummary, detail: GuestDetail | undefined) =>
  !["missing", "retired", "detached"].includes(guest.status) && !detail?.missingSince && !detail?.retiredAt && !detail?.detachedAt;

/** Whether a plan can start from here: never for a machine Octopushy did not create, nor after it is gone for good. */
const canPlan = (detail: GuestDetail | undefined) =>
  Boolean(detail && !detail.attachable && !detail.attachedAt && !detail.retiredAt && !detail.detachedAt);

const planLabel = (detail: GuestDetail | undefined) => (detail?.missingSince && !detail.retiredAt ? "Plan removal" : "Plan");

/** Where Proxmox's own page shows the machine, when the node's endpoint and the VMID are known. */
function proxmoxHref(row: MachineRow | null, guest: GuestSummary | null): string | null {
  const endpoint = row ? nodeEndpoint(row.node) : null;
  const vmid = row?.vmid ?? null;
  if (!endpoint || vmid === null) return null;
  return proxmoxGuestUrl(endpoint, guest ? guestKind(guest) : (row?.observed?.kind ?? "qemu"), vmid);
}

/** Starts a plan of the machine; the run it starts opens. */
function usePlan(id: string) {
  const plan = usePlanGuest();
  const navigate = useNavigate();
  return { start: () => plan.mutate(id, { onSuccess: (started) => navigate(paths.run(started.runId)) }), pending: plan.isPending, error: plan.error };
}

/** Its node, each a link to the node's panel, and its address. */
export function MachineWhere({ model }: { model: MachineModel }) {
  const { row, guest } = model;
  return (
    <>
      {row ? (
        <Link className="where" to={paths.nodePeek(nodeId(row.node))}>
          <KindTile kind="node" size="s" />
          {row.node.host.name}
        </Link>
      ) : guest.host ? (
        <span className="where">
          <KindTile kind="node" size="s" />
          {guest.host}
        </span>
      ) : null}
      <span>{guest.accessAddress ?? "No address"}</span>
    </>
  );
}

/** The workflow's actions that can start now, as buttons; each opens a confirmation naming what runs on the machine. */
function ActionButtons({ model, actions, className }: { model: MachineModel; actions: Action[]; className: string }) {
  const [asked, setAsked] = useState<Action | null>(null);
  return (
    <>
      {actions.map((action) => (
        <button key={action.id} type="button" className={className} title={action.description ?? undefined} onClick={() => setAsked(action)}>
          <Play size={14} aria-hidden="true" />
          {action.id}
        </button>
      ))}
      {asked ? <MachineActionDialog guest={model.guest} action={asked.id} description={asked.description} destructive={asked.destructive} onClose={() => setAsked(null)} /> : null}
    </>
  );
}

/** The actions that can start now, by the rule the command bar uses too (lib/commands' machineCanTakeAction). */
const runnable = ({ guest, row, detail }: Pick<MachineModel, "guest" | "row" | "detail">): Action[] => {
  const configuration = detail?.configuration;
  return configuration && machineCanTakeAction(guest, row?.node ?? null, configuration.refused) ? configuration.actions : [];
};

/**
 * The head's actions. The panel shows the workflow's actions but setup, then Change; setup and Plan are in its menu.
 * The page shows every action, Change and Plan.
 */
export function MachineActions({ model, mode }: { model: MachineModel; mode: Mode }) {
  const { guest, detail } = model;
  const plan = usePlan(guest.id);
  const button = mode === "panel" ? "button button--small" : "button";
  const icon = mode === "panel" ? 15 : 16;
  const actions = runnable(model).filter((a) => mode === "page" || a.id !== "setup");
  return (
    <>
      <ActionButtons model={model} actions={actions} className={button} />
      {changeable(guest, detail) ? (
        <Link className={button} to={paths.machineChange(guest.id)}>
          <Pencil size={icon} aria-hidden="true" />
          Change
        </Link>
      ) : null}
      {mode === "page" && canPlan(detail) ? (
        <button type="button" className={button} onClick={plan.start} disabled={plan.pending}>
          <Play size={icon} aria-hidden="true" />
          {plan.pending ? "Starting…" : planLabel(detail)}
        </button>
      ) : null}
      <MachineMenu guest={guest} row={model.row} mode={mode} className={mode === "page" ? "icon-button icon-button--page" : undefined} />
      {plan.error ? (
        <div className="actions-error">
          <ErrorMessage error={plan.error} />
        </div>
      ) : null}
    </>
  );
}

/** What the menu reads from the machine's detail while it is open: the actions not shown as buttons, and Plan. */
function DetailItems({ guest, row, mode, onAction, onPlan }: { guest: GuestSummary; row: MachineRow | null; mode: Mode | "row"; onAction: (a: Action) => void; onPlan: () => void }) {
  const { data: detail } = useGuest(guest.id);
  const actions = runnable({ guest: detail?.guest ?? guest, row, detail }).filter((a) => mode === "row" || a.id === "setup");
  return (
    <>
      {mode !== "page"
        ? actions.map((action) => (
            <MenuItem key={action.id} icon={<Play size={15} aria-hidden="true" />} onSelect={() => onAction(action)}>
              {action.id}
            </MenuItem>
          ))
        : null}
      {mode !== "page" && canPlan(detail) ? (
        <MenuItem icon={<Play size={15} aria-hidden="true" />} onSelect={onPlan}>
          {planLabel(detail)}
        </MenuItem>
      ) : null}
    </>
  );
}

/**
 * A machine's more menu, on its row, its panel and its page: the workflow's actions and Plan where they are not buttons,
 * Open in Proxmox, the links its definition names, Change and what its change form allows (Upgrade, Detach, Remove),
 * Open as a page (on a row), and in Advanced Edit files.
 */
export function MachineMenu({ guest, row, mode, className }: { guest: GuestSummary; row: MachineRow | null; mode: Mode | "row"; className?: string }) {
  const { advanced } = useViewPrefs();
  const [asked, setAsked] = useState<Action | null>(null);
  const plan = usePlan(guest.id);
  const proxmox = proxmoxHref(row, guest);
  const changes = !["missing", "retired", "detached"].includes(guest.status);
  return (
    <>
      <Menu label={`More for ${guest.name}`} trigger={<Ellipsis size={17} aria-hidden="true" />} className={className} heading={mode === "row" ? guest.name : undefined}>
        <DetailItems guest={guest} row={row} mode={mode} onAction={setAsked} onPlan={plan.start} />
        {proxmox && row ? (
          <MenuLink icon={<ArrowUpRight size={15} aria-hidden="true" />} to={proxmox} target={proxmoxLink(row.node)}>
            Open in Proxmox
          </MenuLink>
        ) : null}
        {guest.links
          .filter((link) => opensInBrowser(link.url))
          .map((link) => (
            <MenuLink key={link.url} icon={<ArrowUpRight size={15} aria-hidden="true" />} to={link.url} external>
              {link.label}
            </MenuLink>
          ))}
        {changes && mode === "row" ? (
          <MenuLink icon={<Pencil size={15} aria-hidden="true" />} to={paths.machineChange(guest.id)}>
            Change
          </MenuLink>
        ) : null}
        {mode === "row" ? (
          <MenuLink icon={<Maximize2 size={15} aria-hidden="true" />} to={paths.machine(guest.id)}>
            Open as a page
          </MenuLink>
        ) : null}
        {advanced ? (
          <MenuLink icon={<FilePen size={15} aria-hidden="true" />} to={paths.editor}>
            Edit files
          </MenuLink>
        ) : null}
        {changes ? <ChangeItems id={guest.id} base={paths.machineChange(guest.id)} /> : null}
      </Menu>
      {plan.error ? (
        <span className="row-alert" role="alert">
          {errorMessage(plan.error)}
        </span>
      ) : null}
      {asked ? <MachineActionDialog guest={guest} action={asked.id} description={asked.description} destructive={asked.destructive} onClose={() => setAsked(null)} /> : null}
    </>
  );
}

/** A failed, blocked, uncertain or invalid machine: the cause, the run, the log's last lines, Open run and Plan again. */
function Failure({ model }: { model: MachineModel }) {
  const { row, guest, detail } = model;
  const run = row?.run ?? [guest.activeRun, guest.lastRun].find((r) => r?.status === guest.status) ?? null;
  const failure = useRunFailure(run);
  const plan = usePlan(guest.id);
  const s = shownState(model);
  const lines = failure?.lines ?? [];
  return (
    <>
      <WhyBlock
        status={s.status}
        word={s.label}
        meta={run ? <>{runTitle(run)} #{run.number} · <RelativeTime value={run.finishedAt ?? run.createdAt} /></> : undefined}
        say={failure?.error ?? run?.detail ?? row?.cause ?? guest.statusDetail}
        actions={
          <>
            {run ? (
              <Link className="button button--small button--ink" to={paths.run(run.id)}>
                Open run
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            ) : null}
            {run?.operation === "provision" && runProblemStatuses.includes(run.status) && canPlan(detail) ? (
              <button type="button" className="button button--small button--on-colour" onClick={plan.start} disabled={plan.pending}>
                <Play size={15} aria-hidden="true" />
                {plan.pending ? "Starting…" : "Plan again"}
              </button>
            ) : null}
          </>
        }
        log={
          lines.length > 0
            ? lines.map((line) => (
                <span key={line.sequence} className={line.stream === "stderr" ? "why__err" : undefined}>
                  <span className="why__time">{formatClock(line.unixMs)}</span> {line.text}
                  {"\n"}
                </span>
              ))
            : undefined
        }
      />
      <ErrorMessage error={plan.error} />
    </>
  );
}

/** Attach a machine Octopushy did not create: the yellow block, as it waits for the operator's decision. */
function Attach({ model }: { model: MachineModel }) {
  const { guest } = model;
  const attach = useAttachGuest();
  const navigate = useNavigate();
  const n = noun(guest);
  return (
    <>
      <WhyBlock
        status="awaiting-approval"
        word="Not attached"
        meta={`VMID ${guest.vmid ?? "—"} on ${guest.host ?? "—"}`}
        say={
          <span className="why__say--long">
            Octopushy did not create this {n}. Attaching it checks it is at that VMID on that node, turns its protection on and binds
            this machine to it. Octopushy then runs its setup and services, and never plans, replaces or deletes it.
          </span>
        }
        actions={
          <button
            type="button"
            className="button button--small button--ink"
            disabled={attach.isPending}
            onClick={() => attach.mutate(guest.id, { onSuccess: (started) => navigate(paths.run(started.runId)) })}
          >
            {attach.isPending ? "Starting…" : "Attach"}
          </button>
        }
      />
      <ErrorMessage error={attach.error} />
    </>
  );
}

/**
 * The machine's run, when it needs saying: one waiting for approval, one running, and with `failed` one that failed. A
 * notice that does not end the story (a deleted folder, a machine to attach) shows it underneath.
 */
function runNow(model: MachineModel, failed: boolean) {
  const { guest } = model;
  const run = guest.activeRun;
  if (run?.status === "awaiting-approval") return <WaitingRun run={run} />;
  if (shownState(model).status === "running" || (run && busyStatuses.includes(run.status))) {
    return (
      <WhyNote status="running" actions={run ? <Link className="button button--small" to={paths.run(run.id)}>Open run</Link> : null}>
        {run ? `${runTitle(run)} #${run.number} is running.` : guest.statusDetail}
      </WhyNote>
    );
  }
  if (failed && runProblemStatuses.includes(guest.status)) return <Failure model={model} />;
  return null;
}

/** Why it is not fine, first: gone for good, folder deleted, not attached, waiting, running, node offline, failed, drift, down. */
function Why({ model }: { model: MachineModel }) {
  const { row, guest, detail } = model;
  const plan = usePlan(guest.id);
  const n = noun(guest);
  const s = shownState(model);

  if (detail?.detachedAt) {
    return (
      <WhyNote status="detached">
        <RelativeTime value={detail.detachedAt} />. {detail.detachedBy ? `${detail.detachedBy} detached the guest. ` : null}Octopushy no longer
        manages its {n}, which was left as it was; its node lists it as one Octopushy does not manage.
      </WhyNote>
    );
  }
  if (detail?.retiredAt) {
    return (
      <WhyNote status="retired">
        <RelativeTime value={detail.retiredAt} />. The {n} was removed and verified absent. Its runs stay on record.
      </WhyNote>
    );
  }
  if (detail?.missingSince) {
    // The notice and the removal run together: the run proposed for the deleted folder waits for approval here.
    return (
      <>
        <WhyBlock
          status="missing"
          word="Folder deleted"
          meta={<RelativeTime value={detail.missingSince} />}
          say={
            <span className="why__say--long">
              Octopushy proposes removing the {n} using its last applied definition and its approval and destructive policy. If no removal
              run is shown, use Plan removal. Restore the folder to keep it; that cancels a removal that has not started changing anything.
            </span>
          }
          actions={
            <>
              {canPlan(detail) ? (
                <button type="button" className="button button--small button--ink" onClick={plan.start} disabled={plan.pending}>
                  <Play size={15} aria-hidden="true" />
                  {plan.pending ? "Starting…" : "Plan removal"}
                </button>
              ) : null}
              <DetachGuest id={guest.id} address={guest.address} noun={n} />
            </>
          }
        />
        <ErrorMessage error={plan.error} />
        {runNow(model, true)}
      </>
    );
  }
  if (detail?.attachable) {
    return (
      <>
        <Attach model={model} />
        {runNow(model, true)}
      </>
    );
  }
  const now = runNow(model, false);
  if (now) return now;
  if (s.status === "node-offline" && row) {
    return (
      <WhyNote
        status="node-offline"
        actions={
          <Link className="button button--small" to={paths.nodePeek(nodeId(row.node))}>
            Open {row.node.host.name}
          </Link>
        }
      >
        {row.node.host.name} is offline.
      </WhyNote>
    );
  }
  if (["failed", "blocked", "uncertain", "invalid"].includes(guest.status)) return <Failure model={model} />;
  const drift = guest.drift;
  if (drift?.kind === "missing") {
    return <WhyBlock status="gone" word={`${humanize(n)} ${drift.vmid} is gone`} meta={<RelativeTime value={drift.observedAt} />} say={drift.detail} />;
  }
  if (drift?.kind === "moved") {
    return (
      <WhyBlock
        status="moved"
        word={`Moved to ${drift.observedHost ?? "another node"}`}
        meta={<RelativeTime value={drift.observedAt} />}
        say={drift.detail}
        actions={
          drift.observedHost && changeable(guest, detail) ? (
            <Link className="button button--small button--ink" to={`${paths.machineChange(guest.id)}?host=${encodeURIComponent(drift.observedHost)}`}>
              Accept placement
            </Link>
          ) : undefined
        }
      />
    );
  }
  if (s.status === "down" && row?.check) {
    return (
      <WhyBlock status="down" word={s.label} meta={row.check.since ? <>since <RelativeTime value={row.check.since} /></> : undefined} say={row.cause} />
    );
  }
  // Pending and the like: what the server says of it.
  if (guest.statusDetail && guest.status !== "in-sync") return <WhyNote status={guest.status}>{guest.statusDetail}</WhyNote>;
  return null;
}

/** The setup that does not start, and why: a configure run is refused until it is fixed. */
function Refused({ model }: { model: MachineModel }) {
  const refused = model.detail?.configuration?.refused;
  if (!refused) return null;
  return (
    <WhyNote status="blocked" word="Setup does not start">
      {refused}
    </WhyNote>
  );
}

/** Its services, each opening its panel on Services, with the state of those that are not fine. */
function Services({ model }: { model: MachineModel }) {
  const { row, guest } = model;
  const list = row
    ? row.services.map((s) => ({ id: s.id, service: s.service, status: s.state, label: s.stateLabel, marked: s.attention || s.state === "running" }))
    : guest.services
        .filter((s) => s.status !== "retired" && s.status !== "detached")
        .map((s) => ({ id: s.id, service: s, status: s.status, label: undefined, marked: s.status !== "in-sync" }));
  if (list.length === 0) return null;
  return (
    <DetailSection title="Services" count={list.length}>
      <ul className="mchips" aria-label={`Services on ${guest.name}`}>
        {list.map((s) => (
          <li key={s.id}>
            <Link className="mchip" to={paths.servicePeek(s.id)}>
              <ServiceIcon service={s.service} size="s" />
              <span className="mchip__name">{s.service.name}</span>
              {s.marked ? <StateMark status={s.status} label={s.label} iconOnly /> : null}
            </Link>
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}

function field(sections: DefinitionSection[] | null, section: string, key: string): DefinitionField | undefined {
  return sections?.find((s) => s.id === section)?.fields.find((f) => f.key === key);
}

function text(f: DefinitionField | undefined): string | null {
  return f?.value.kind === "text" ? f.value.text : null;
}

/** The declared disks: one as written, several summed when they are all in GiB. */
function disks(sections: DefinitionSection[] | null): string | null {
  const all = sections?.find((s) => s.id === "hardware")?.fields.filter((f) => f.key.startsWith("disks")) ?? [];
  const sizes = all.map(text).filter((t): t is string => t !== null);
  if (sizes.length <= 1) return sizes[0] ?? null;
  const gib = sizes.map((t) => /^(\d+(?:\.\d+)?) GiB$/.exec(t)?.[1]);
  const total = gib.every(Boolean) ? `${gib.reduce((sum, v) => sum + Number(v), 0)} GiB` : sizes[0];
  return `${total} · ${sizes.length} disks`;
}

const definitionOf = (detail: GuestDetail | undefined) => (detail?.definitionText ? readDefinition(detail.definitionText, "guest") : null);

/** Size, disk and power; with the technical toggle its VMID, workflow and network; with uptime its 30 days. */
function Facts({ model }: { model: MachineModel }) {
  const { guest, detail, checks, row } = model;
  const { show } = useViewPrefs();
  const sections = definitionOf(detail);
  const vm = guest.observed;
  const observed = sizeText(vm?.maxCpu, vm?.maxMemoryBytes);
  const cores = text(field(sections, "hardware", "cores"));
  const declared = [cores ? `${cores} ${cores === "1" ? "core" : "cores"}` : null, text(field(sections, "hardware", "memory"))].filter(Boolean);
  const size = observed ?? (declared.length > 0 ? `${declared.join(" · ")}, declared` : null);
  const disk = disks(sections);
  const network = [text(field(sections, "network", "mode")), text(field(sections, "network", "bridge"))].filter(Boolean).join(", ");
  const check = checks.find((c) => c.status === "down") ?? checks.find((c) => c.status === "up") ?? checks[0];
  const kind = checks.length > 0 && checks.every((c) => c.kind === "guest-ssh") ? "SSH" : checks.length > 0 && checks.every((c) => c.kind === "guest-http") ? "HTTP" : "Uptime";
  const facts: [string, ReactNode][] = [];
  if (size) facts.push(["Size", size]);
  if (disk) {
    facts.push([
      "Disk",
      detail?.diskReport ? (
        <span key="disk">
          {disk}
          <span className="mfacts__note">declared</span>
        </span>
      ) : (
        disk
      ),
    ]);
  }
  facts.push([
    "Power",
    vm ? (
      <span key="power">
        {humanize(vm.status ?? "unknown")}
        {vm.uptimeSeconds ? <span className="mfacts__note">up {formatUptime(vm.uptimeSeconds)}</span> : null}
      </span>
    ) : (
      "Not observed"
    ),
  ]);
  if (show("tech")) {
    facts.push([noun(guest) === "VM" ? "VM" : "Container", row?.vmid ?? guest.vmid ?? vm?.vmid ?? "—"]);
    facts.push(["Workflow", guest.workflow?.resolved ?? guest.workflow?.reference ?? "—"]);
    if (network) facts.push(["Network", network]);
  }
  if (show("uptime") && check) {
    facts.push([
      `${kind}, 30 days`,
      <span key="up">
        {formatPercent(percentOf(checks, "month"))}
        <span className="mfacts__note">
          {check.status === "up" && check.elapsedMs !== null ? `answers in ${check.elapsedMs} ms` : (check.detail ?? (check.status === "down" ? "Down" : "Not checked yet"))}
        </span>
      </span>,
    ]);
  }
  return (
    <section className="psec" aria-label="Facts">
      <dl className="mfacts">
        {facts.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {show("uptime") && checks.length > 0 ? (
        <div className="psec__strip">
          <DayStrip label={`Uptime of ${guest.name}`} checks={checks} />
        </div>
      ) : null}
      {detail?.attachedAt ? (
        <p className="mfacts__line">
          Attached <RelativeTime value={detail.attachedAt} />. {detail.attachedBy} attached this guest to a {noun(guest)} Octopushy did not create;
          Octopushy never plans, replaces or deletes it.
        </p>
      ) : null}
    </section>
  );
}

/** The pages its definition links, such as its own admin console. */
function Links({ model }: { model: MachineModel }) {
  const links = model.guest.links.filter((l) => opensInBrowser(l.url));
  if (links.length === 0) return null;
  return (
    <DetailSection title="Links">
      <ul className="prows" aria-label={`Links of ${model.guest.name}`}>
        {links.map((link) => (
          <li key={link.url} className="prow prow--link">
            <span className="prow__main">
              <a className="prow__title" href={link.url} target="_blank" rel="noreferrer">
                {link.label}
              </a>
              <span className="prow__sub mono">{link.url}</span>
            </span>
            <a className="icon-button" href={link.url} target="_blank" rel="noreferrer" aria-label={`Open ${link.label}`} title={link.url}>
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}

function Credentials({ model }: { model: MachineModel }) {
  const variables = useVariables();
  const list = credentialsOf(variables.data, model.guest.address);
  if (list.length === 0) return null;
  return (
    <DetailSection
      title="Credentials"
      end={
        <Link className="psec__link" to={paths.vault}>
          Vault
          <ChevronRight size={14} aria-hidden="true" />
        </Link>
      }
    >
      <CredentialList owner={model.guest.address} credentials={list} label={`Credentials of ${model.guest.name}`} />
    </DetailSection>
  );
}

/** Each schedule: its action, when, when it runs next, and what its last firing did. A problem stays visible. */
function Schedules({ model }: { model: MachineModel }) {
  const schedules = model.detail?.configuration?.schedules ?? [];
  if (schedules.length === 0) return null;
  return (
    <DetailSection title="Schedules" count={schedules.length}>
      <ul className="prows" aria-label="Schedules">
        {schedules.map((s) => (
          <li key={`${s.action} ${s.cron}`} className="prow prow--link">
            <CalendarClock size={16} className="msched__icon" aria-hidden="true" />
            <span className="prow__main">
              <span className="prow__title mono">{s.action}</span>
              <span className="prow__sub">
                <span className="mono">{s.cron}</span> {s.timezone}
                {s.lastRunDetail ? ` · ${s.lastRunDetail}` : ""}
                {s.note ? ` · ${s.note}` : ""}
              </span>
            </span>
            <span className="prow__end">{s.nextAt ? <>Next <RelativeTime value={s.nextAt} /></> : "Never"}</span>
            {s.lastRunId ? (
              <Link className="msched__last" to={paths.run(s.lastRunId)} aria-label={`Last run, #${s.lastRunNumber}`}>
                {s.lastRunStatus ? <StateMark status={s.lastRunStatus} iconOnly /> : null}#{s.lastRunNumber}
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}

function Runs({ model, mode }: { model: MachineModel; mode: Mode }) {
  const { detail, guest } = model;
  if (!detail) return <Skeleton height={64} />;
  if (mode === "page") {
    return (
      <DetailSection title="Runs" count={detail.runs.length || null}>
        <div id="runs">{detail.runs.length > 0 ? <RunRows runs={detail.runs} label={`Runs of ${guest.name}`} /> : <p className="muted">No runs yet.</p>}</div>
      </DetailSection>
    );
  }
  if (detail.runs.length === 0) return null;
  return (
    <DetailSection
      title="Runs"
      end={
        detail.runs.length > 3 ? (
          <Link className="psec__link" to={`${paths.machine(guest.id)}#runs`}>
            All {detail.runs.length}
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
        ) : undefined
      }
    >
      <RunRows runs={detail.runs.slice(0, 3)} label={`Last runs of ${guest.name}`} />
    </DetailSection>
  );
}

/** Advanced: workflow, revisions, binding and what Proxmox reports; the YAML in the panel. */
function State({ model, mode }: { model: MachineModel; mode: Mode }) {
  const { detail, guest } = model;
  if (!detail) return null;
  const vm = guest.observed;
  const binding = detail.binding;
  const at = (value: string | null) => (value ? <> <RelativeTime value={value} /></> : null);
  return (
    <DetailSection
      title="State"
      advanced
      end={mode === "panel" && detail.definitionText !== null ? <ViewYamlButton small file={detail.definitionFile} text={detail.definitionText} issues={detail.issues} /> : undefined}
    >
      <KeyValue
        items={[
          { term: "Workflow", value: <WorkflowLabel workflow={guest.workflow} /> },
          { term: "Desired", value: <Commit commit={detail.desiredCommit} /> },
          { term: "Checked", value: <span><Commit commit={detail.checkedCommit} />{at(detail.checkedAt)}</span> },
          { term: "Applied", value: <span><Commit commit={detail.appliedCommit} />{at(detail.appliedAt)}</span> },
          { term: "Verified", value: <RelativeTime value={detail.verifiedAt} empty="Never" /> },
          { term: "In sync", value: detail.inSync ? "Yes" : "No" },
          ...(binding
            ? [
                { term: "Installation", value: <span className="mono">{binding.installation}</span> },
                { term: "VMID", value: <span className="num">{binding.vmid}</span> },
                { term: "Bound", value: <RelativeTime value={binding.boundAt} /> },
              ]
            : [{ term: "Bound", value: <span className="muted">Not yet: after the first successful apply.</span> }]),
          ...(vm
            ? [
                ...(binding ? [] : [{ term: "VMID", value: <span className="num">{vm.vmid}</span> }]),
                { term: "Name", value: <span className="mono">{vm.name ?? "—"}</span> },
                { term: "Host", value: <span className="mono">{vm.host ?? "—"}</span> },
                { term: "Template", value: vm.template ? "Yes" : "No" },
                { term: "Tags", value: <LabelList labels={vm.tags} /> },
              ]
            : [{ term: "Proxmox", value: <span className="muted">Not observed: its node has not reported a {noun(guest)} with this VMID.</span> }]),
        ]}
      />
    </DetailSection>
  );
}

/** Advanced: the setup stage, its last success and the store values it follows. */
function Setup({ model }: { model: MachineModel }) {
  const configuration = model.detail?.configuration;
  if (!configuration) return null;
  return (
    <DetailSection title="Setup" advanced>
      <KeyValue
        items={[
          { term: "Workflow", value: <span className="mono">{configuration.workflow}</span> },
          {
            term: "Last success",
            value: configuration.appliedAt ? (
              <span>
                <span className="mono">{configuration.appliedAction}</span> <Commit commit={configuration.appliedCommit} />{" "}
                <RelativeTime value={configuration.appliedAt} />
              </span>
            ) : (
              "Never"
            ),
          },
          { term: "In sync", value: configuration.inSync ? "Yes" : "No" },
        ]}
      />
      {configuration.secrets.length > 0 ? (
        <ul className="stack stack--small msetup__secrets" aria-label="Store values">
          {configuration.secrets.map((secret) => (
            <FollowedSecretRow key={secret.key} secret={secret} />
          ))}
        </ul>
      ) : null}
    </DetailSection>
  );
}

/** Advanced: Octopushy's key on the machine, with Rotate key, and its SSH host key. */
function Access({ model }: { model: MachineModel }) {
  const { detail, guest } = model;
  if (!detail?.managedAccess && !detail?.hostKey) return null;
  return (
    <DetailSection title="Access" advanced>
      <div className="stack">
        {detail.managedAccess ? <ManagedAccessDetails id={guest.id} access={detail.managedAccess} /> : null}
        {detail.hostKey ? (
          <div className="stack stack--small" id="host-key">
            <h4 className="msub">Host key</h4>
            <ManagedHostKeyDetails hostKey={detail.hostKey} />
          </div>
        ) : null}
      </div>
    </DetailSection>
  );
}

/** Advanced: approval and destructive policy, and the agents that may run it. */
function Policy({ model }: { model: MachineModel }) {
  const { detail } = model;
  if (!detail) return null;
  return (
    <DetailSection title="Policy" advanced>
      <PolicyView policy={detail.policy} />
      <KeyValue
        items={[
          {
            term: "Agent labels",
            value: (
              <span className="inline-group">
                <LabelList labels={detail.agentLabels} empty="Any agent" />
                {detail.agentLabelsSetBy ? <span className="muted small">set by {detail.agentLabelsSetBy}</span> : null}
              </span>
            ),
          },
        ]}
      />
    </DetailSection>
  );
}

/** Advanced, on the page: the definition, with what is not applied yet marked against the last applied files. */
function Sheet({ model }: { model: MachineModel }) {
  const { detail } = model;
  if (!detail) return null;
  // A provision run applies the machine itself, a configure run what goes on it: each is compared with what its last run had.
  const applied = [
    ...(!detail.inSync && detail.appliedDefinitionText ? [{ text: detail.appliedDefinitionText, sections: ["general", "hardware", "network"] }] : []),
    ...(detail.configuration && !detail.configuration.inSync && detail.configuration.appliedDefinitionText
      ? [{ text: detail.configuration.appliedDefinitionText, sections: ["inputs", "secrets", "access"] }]
      : []),
  ];
  return <DefinitionSheet file={detail.definitionFile} text={detail.definitionText} kind="guest" issues={detail.issues} applied={applied} />;
}

function Outputs({ model }: { model: MachineModel }) {
  const outputs = model.detail?.outputs;
  if (outputs === null || outputs === undefined) return null;
  return (
    <section className="psec" data-advanced>
      <details className="outputs">
        <summary>Outputs</summary>
        <JsonBlock value={outputs} />
      </details>
    </section>
  );
}

/**
 * The machine's sections in Deck's order: why it is not fine, its services, its size and power, its links, credentials
 * and schedules, its runs; Advanced adds its state, setup, access, policy and (on the page) its definition. The panel
 * stacks them; the page puts history and Advanced's on the right.
 */
export function MachineSections({ model, mode }: { model: MachineModel; mode: Mode }) {
  const { advanced } = useViewPrefs();
  const { detail } = model;
  const issues =
    detail && detail.issues.length > 0 ? (
      <DetailSection key="issues" title="Issues" count={detail.issues.length}>
        <div id="issues">
          <IssueList issues={detail.issues} />
        </div>
      </DetailSection>
    ) : null;
  const main: ReactNode[] = [
    <Why key="why" model={model} />,
    <Refused key="refused" model={model} />,
    <Services key="services" model={model} />,
    <Facts key="facts" model={model} />,
    <MachineDisk key="disk" model={model} />,
    <Links key="links" model={model} />,
    <Credentials key="creds" model={model} />,
    <Schedules key="schedules" model={model} />,
    issues,
    advanced && mode === "page" ? <Sheet key="sheet" model={model} /> : null,
  ];
  const side: ReactNode[] = [
    <Runs key="runs" model={model} mode={mode} />,
    mode === "page" ? <RecentChanges key="changes" resourceId={model.id} /> : null,
    ...(advanced
      ? [
          <State key="state" model={model} mode={mode} />,
          <Setup key="setup" model={model} />,
          <Access key="access" model={model} />,
          <Policy key="policy" model={model} />,
          mode === "page" ? <Outputs key="outputs" model={model} /> : null,
        ]
      : []),
  ];
  if (mode === "panel") {
    return (
      <>
        {model.detailError && !detail ? <ErrorMessage error={model.detailError} title="The machine's detail could not be loaded" /> : null}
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

/** A managed machine's side panel on the Machines list. */
export function MachinePanel({ row }: { row: MachineRow }) {
  const loaded = useMachineModel(row.id, row);
  // The row is there, so the model is too; the detail fills in as it arrives.
  const model = loaded.model ?? { id: row.id, guest: row.guest!, row, detail: undefined, detailError: loaded.error, checks: row.entry?.checks ?? [] };
  const s = shownState(model);
  return (
    <SidePanel
      title={row.name}
      tile={<MachineTile type={model.guest.type} kind={model.guest.observed?.kind} size="l" />}
      state={<StateMark status={s.status} label={s.label} />}
      sub={<MachineWhere model={model} />}
      actions={<MachineActions model={model} mode="panel" />}
    >
      <MachineSections model={model} mode="panel" />
    </SidePanel>
  );
}

/** A machine Proxmox lists that no definition manages: what Proxmox says of it, and the way to it in Proxmox. */
export function UnmanagedPanel({ row }: { row: MachineRow }) {
  const vm = row.observed;
  const proxmox = proxmoxHref(row, null);
  const size = sizeText(row.cores, row.memoryBytes);
  return (
    <SidePanel
      title={row.name}
      tile={<MachineTile kind={vm?.kind} size="l" plain />}
      state={<StateMark status={row.state} />}
      sub={
        <>
          <Link className="where" to={paths.nodePeek(nodeId(row.node))}>
            <KindTile kind="node" size="s" />
            {row.node.host.name}
          </Link>
          <span>{kindText(row)}</span>
        </>
      }
      actions={
        proxmox ? (
          <a className="button button--small" href={proxmox} {...proxmoxLink(row.node)}>
            <ArrowUpRight size={15} aria-hidden="true" />
            Open in Proxmox
          </a>
        ) : undefined
      }
    >
      <WhyNote status="unmanaged">Proxmox lists it, but no definition manages it. Octopushy never touches it, and nothing checks it.</WhyNote>
      <section className="psec" aria-label="Facts">
        <dl className="mfacts">
          {size ? (
            <div>
              <dt>Size</dt>
              <dd>{size}</dd>
            </div>
          ) : null}
          <div>
            <dt>Power</dt>
            <dd>{humanize(vm?.status ?? "unknown")}</dd>
          </div>
          {vm?.template ? (
            <div>
              <dt>Template</dt>
              <dd>Yes</dd>
            </div>
          ) : null}
          {vm && vm.tags.length > 0 ? (
            <div>
              <dt>Tags</dt>
              <dd>
                <LabelList labels={vm.tags} />
              </dd>
            </div>
          ) : null}
        </dl>
      </section>
    </SidePanel>
  );
}
