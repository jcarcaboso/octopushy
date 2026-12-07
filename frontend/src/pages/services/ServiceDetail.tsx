import { ArrowRight, ArrowUpRight, ChevronRight, Pencil, Play, Rocket } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useRemoveService, useVariables } from "../../api/queries";
import { CredentialList } from "../../components/credentials/CredentialList";
import { DefinitionSheet, ViewYamlButton } from "../../components/DefinitionSheet";
import { DetachService } from "../../components/DetachService";
import { DayStrip } from "../../components/DayStrip";
import { IssueList } from "../../components/IssueList";
import { KindTile, MachineTile } from "../../components/KindTile";
import { KeyValue } from "../../components/KeyValue";
import { Commit } from "../../components/Mono";
import { RecentChanges } from "../../components/ChangeActions";
import { DetailSection, WhyBlock, WhyNote } from "../../components/panel/Section";
import { RunRows } from "../../components/panel/RunRows";
import { SidePanel } from "../../components/panel/SidePanel";
import { useRunFailure } from "../../components/panel/useRunFailure";
import { PolicyView } from "../../components/PolicyView";
import { LabelList } from "../../components/LabelEditor";
import { RelativeTime } from "../../components/RelativeTime";
import { ServiceIcon } from "../../components/ServiceIcon";
import { StateMark } from "../../components/StateMark";
import { ErrorMessage, Skeleton } from "../../components/States";
import { WorkflowLabel } from "../../components/WorkflowLabel";
import { credentialsOf } from "../../lib/credentials";
import { busyStatuses, formatPercent, opensInBrowser, percentOf, runProblemStatuses } from "../../lib/inventory";
import { paths } from "../../lib/paths";
import { runTitle } from "../../lib/runs";
import { formatClock } from "../../lib/time";
import { useViewPrefs } from "../../lib/viewPrefs";
import { WaitingRun } from "../run/WaitingRun";
import { shownState, type ServiceRow } from "./rows";
import { useServiceModel, type ServiceModel } from "./useServiceModel";
import { ServiceMenu } from "./ServiceMenu";
import { useDeploy } from "./useDeploy";
import { nodeId } from "../../lib/capacity";

/** Where it runs: its machine and its node, each a link. */
export function ServiceWhere({ model }: { model: ServiceModel }) {
  const { row, detail } = model;
  const guestId = row?.machine.id ?? detail?.guestId ?? null;
  const guestName = row?.machine.name ?? detail?.guestAddress?.split("/").pop() ?? null;
  return (
    <>
      {guestName ? (
        guestId ? (
          <Link className="where" to={paths.machinePeek(guestId)}>
            {/* The name says what it is; the tile's own name (VM, Container) would run into it. */}
            <span aria-hidden="true">
              <MachineTile type={row?.machine.type} kind={row?.machine.observed?.kind} size="s" />
            </span>
            {guestName}
          </Link>
        ) : (
          <span className="where">{guestName}</span>
        )
      ) : null}
      {row ? (
        <Link className="where" to={paths.nodePeek(nodeId(row.node))}>
          <KindTile kind="node" size="s" />
          {row.node.host.name}
        </Link>
      ) : null}
    </>
  );
}

/** Open link, Deploy and Change as buttons, then the more menu. Deploy leaves for the failure block's Deploy again. */
export function ServiceActions({ model, size }: { model: ServiceModel; size: "small" | "page" }) {
  const { service } = model;
  const deploy = useDeploy(service.id);
  const s = shownState(model.row, model.service);
  const managed = !["missing", "retired", "detached"].includes(service.status);
  const link = service.links[0];
  const button = size === "small" ? "button button--small" : "button";
  const icon = size === "small" ? 15 : 16;
  return (
    <>
      {link && opensInBrowser(link) ? (
        <a className={model.row?.attention ? button : `${button} button--primary`} href={link} target="_blank" rel="noreferrer">
          <ArrowUpRight size={icon} aria-hidden="true" />
          Open link
        </a>
      ) : null}
      {managed && s.status !== "failed" ? (
        <button type="button" className={button} onClick={deploy.deploy} disabled={deploy.pending}>
          <Rocket size={icon} aria-hidden="true" />
          {deploy.pending ? "Starting…" : "Deploy"}
        </button>
      ) : null}
      {managed ? (
        <Link className={button} to={paths.serviceChange(service.id)}>
          <Pencil size={icon} aria-hidden="true" />
          Change
        </Link>
      ) : null}
      <ServiceMenu service={service} className={size === "page" ? "icon-button icon-button--page" : undefined} />
      {deploy.error ? (
        <div className="actions-error">
          <ErrorMessage error={deploy.error} />
        </div>
      ) : null}
    </>
  );
}

/** The failure's block: the cause in a sentence, Open run and Deploy again, and the log's last lines under it. */
function Failure({ model }: { model: ServiceModel }) {
  const { row, service } = model;
  // Without a list row (a page opened before the inventory loads), the run behind the deploy status.
  const run = row?.run ?? [service.activeRun, service.lastRun].find((r) => r?.status === service.status) ?? null;
  const failure = useRunFailure(run);
  const deploy = useDeploy(service.id);
  const s = shownState(model.row, model.service);
  const lines = failure?.lines ?? [];
  return (
    <>
      <WhyBlock
        status={s.status}
        word={s.label}
        meta={run ? <>{runTitle(run)} #{run.number} · <RelativeTime value={run.finishedAt ?? run.createdAt} /></> : undefined}
        say={failure?.error ?? run?.detail ?? row?.cause ?? service.statusDetail}
        actions={
          <>
            {run ? (
              <Link className="button button--small button--ink" to={paths.run(run.id)}>
                Open run
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            ) : null}
            {s.status === "failed" ? (
              <button type="button" className="button button--small button--on-colour" onClick={deploy.deploy} disabled={deploy.pending}>
                <Rocket size={15} aria-hidden="true" />
                {deploy.pending ? "Starting…" : "Deploy again"}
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
      <ErrorMessage error={deploy.error} />
    </>
  );
}

/**
 * The service's run, when it needs saying: one waiting for approval, one running, and with `failed` one that failed. The
 * deleted folder's notice shows it underneath, so the removal run waiting for approval is there to approve.
 */
function runNow(model: ServiceModel, failed: boolean) {
  const { service } = model;
  const run = service.activeRun;
  const status = shownState(model.row, service).status;
  if (run?.status === "awaiting-approval") return <WaitingRun run={run} />;
  if (status === "running" || (run && busyStatuses.includes(run.status))) {
    return (
      <WhyNote status="running" actions={run ? <Link className="button button--small" to={paths.run(run.id)}>Open run</Link> : null}>
        {run ? `${runTitle(run)} #${run.number} is running.` : service.statusDetail}
      </WhyNote>
    );
  }
  if (failed && runProblemStatuses.includes(service.status)) return <Failure model={model} />;
  return null;
}

/** Why it is not fine, first: the failure, the run that waits for approval, the deleted folder, the link down. */
function Why({ model }: { model: ServiceModel }) {
  const { row, service, detail } = model;
  const remove = useRemoveService(service.id);
  const navigate = useNavigate();
  const s = shownState(model.row, model.service);
  const missing = Boolean(detail?.missingSince && !detail.retiredAt);

  if (missing && detail) {
    return (
      <>
        <WhyBlock
          status="missing"
          word="Folder deleted"
          meta={<RelativeTime value={detail.missingSince} />}
          say={
            detail.removable
              ? "Octopushy proposes removing this service using its last applied definition and its approval and destructive policy. If no removal run is shown, use Plan removal. Restore the folder to keep managing it, or use Detach instead to forget it without touching the guest."
              : (service.statusDetail ??
                "This service's workflow declares no removal steps, so nothing was removed and what it deployed is still on the guest. Restore the folder to keep managing it, or use Detach instead to forget it.")
          }
          actions={
            <>
              {detail.removable ? (
                <button type="button" className="button button--small button--ink" onClick={() => remove.mutate(undefined, { onSuccess: (started) => navigate(paths.run(started.runId)) })} disabled={remove.isPending}>
                  <Play size={15} aria-hidden="true" />
                  {remove.isPending ? "Starting…" : "Plan removal"}
                </button>
              ) : null}
              <DetachService id={service.id} address={service.address} small />
            </>
          }
        />
        <ErrorMessage error={remove.error} />
        {runNow(model, true)}
      </>
    );
  }
  if (detail?.detachedAt) {
    return (
      <WhyNote status="detached" word={`Detached`}>
        <RelativeTime value={detail.detachedAt} />. {detail.detachedBy ? `${detail.detachedBy} detached the service. ` : null}Octopushy no longer manages it, and what it
        deployed was left on the guest. Its runs stay on record.
      </WhyNote>
    );
  }
  if (detail?.retiredAt) {
    return (
      <WhyNote status="retired" word="Retired">
        <RelativeTime value={detail.retiredAt} />. This service was removed. Its runs stay on record.
      </WhyNote>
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
  if (["failed", "blocked", "uncertain", "invalid"].includes(s.status)) return <Failure model={model} />;
  if (s.status === "down" && row?.check) {
    return (
      <WhyBlock
        status="down"
        word={s.label}
        meta={row.check.since ? <>since <RelativeTime value={row.check.since} /></> : undefined}
        say={row.cause}
      />
    );
  }
  if (service.statusDetail && service.status !== "in-sync") return <WhyNote status={service.status}>{service.statusDetail}</WhyNote>;
  return null;
}

/** What a check says of a link or name, as a state. */
const checkStatus = (check: ServiceModel["checks"][number] | null) =>
  !check ? "unchecked" : check.status === "pending" ? "pending" : check.status === "down" ? "down" : "up";

/**
 * Each link with what its check says; latency with the technical columns, the 30-day strip with uptime. Advanced adds
 * the names the service's stages set: under the link they stand for, or as rows of their own.
 */
function Links({ model }: { model: ServiceModel }) {
  const { service, checks } = model;
  const { show, advanced } = useViewPrefs();
  const names = advanced ? service.names : [];
  const ownNames = names.filter((n) => !service.links.includes(n.url));
  if (service.links.length === 0 && ownNames.length === 0) return null;
  const month = percentOf(checks, "month");
  return (
    <DetailSection title="Links" end={show("uptime") && month !== null ? `${formatPercent(month)} in 30 days` : undefined}>
      <ul className="prows" aria-label={`Links of ${service.name}`}>
        {service.links.map((link) => {
          const check = checks.find((c) => c.url === link) ?? null;
          const host = URL.canParse(link) ? new URL(link).host + (new URL(link).pathname === "/" ? "" : new URL(link).pathname) : link;
          const opens = opensInBrowser(link);
          const status = checkStatus(check);
          const name = names.find((n) => n.url === link);
          return (
            <li key={link} className="prow prow--link">
              <span className="prow__main">
                {opens ? (
                  <a className="prow__title" href={link} target="_blank" rel="noreferrer">
                    {host}
                  </a>
                ) : (
                  <span className="prow__title mono">{link}</span>
                )}
                {name ? <span className="prow__sub"><span className="mono">{name.name}</span> set by stage {name.stage}</span> : null}
              </span>
              {show("tech") && check?.status === "up" && check.elapsedMs !== null ? <span className="prow__end">{check.elapsedMs} ms</span> : null}
              <StateMark status={status} label={status === "pending" ? "Not checked yet" : undefined} variant={status === "up" ? "quiet" : "plain"} />
              {opens ? (
                <a className="icon-button" href={link} target="_blank" rel="noreferrer" aria-label={`Open ${host}`} title={`Open ${host}`}>
                  <ArrowUpRight size={16} aria-hidden="true" />
                </a>
              ) : (
                <span className="ctl-gap" aria-hidden="true" />
              )}
            </li>
          );
        })}
        {ownNames.map((n) => {
          const status = checkStatus(checks.find((c) => c.url === n.url) ?? null);
          return (
            <li key={n.name} className="prow prow--link">
              <span className="prow__main">
                <span className="prow__title mono">{n.name}</span>
                <span className="prow__sub">set by stage {n.stage}</span>
              </span>
              <StateMark status={status} label={status === "pending" ? "Not checked yet" : undefined} variant={status === "up" ? "quiet" : "plain"} />
              <span className="ctl-gap" aria-hidden="true" />
            </li>
          );
        })}
      </ul>
      {show("uptime") && checks.length > 0 ? (
        <div className="psec__strip">
          <DayStrip label={`Uptime of ${service.name}`} checks={checks} />
        </div>
      ) : null}
    </DetailSection>
  );
}

function Credentials({ model }: { model: ServiceModel }) {
  const variables = useVariables();
  const list = credentialsOf(variables.data, model.service.address);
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
      <CredentialList owner={model.service.address} credentials={list} label={`Credentials of ${model.service.name}`} />
    </DetailSection>
  );
}

function Runs({ model, mode }: { model: ServiceModel; mode: "panel" | "page" }) {
  const { detail, service } = model;
  if (!detail) return <Skeleton height={64} />;
  if (mode === "page") {
    return (
      <DetailSection title="Runs" count={detail.runs.length || null}>
        <div id="runs">
          {detail.runs.length > 0 ? <RunRows runs={detail.runs} label={`Runs of ${service.name}`} /> : <p className="muted">No runs yet.</p>}
        </div>
      </DetailSection>
    );
  }
  if (detail.runs.length === 0) return null;
  return (
    <DetailSection
      title="Runs"
      end={
        detail.runs.length > 3 ? (
          <Link className="psec__link" to={`${paths.service(service.id)}#runs`}>
            All {detail.runs.length}
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
        ) : undefined
      }
    >
      <RunRows runs={detail.runs.slice(0, 3)} label={`Last runs of ${service.name}`} />
    </DetailSection>
  );
}

/** Advanced, on the page: the definition as a sheet, with what is not applied yet marked against the last applied file. */
function Sheet({ model }: { model: ServiceModel }) {
  const { detail, service } = model;
  if (!detail) return null;
  return (
    <DefinitionSheet
      file={detail.definitionFile}
      text={detail.definitionText}
      kind="service"
      issues={detail.issues}
      // A pipeline applies the inputs and the secrets; links, description and policy run nothing. In sync, the older file deploys the same.
      applied={service.status !== "in-sync" && detail.appliedDefinitionText ? [{ text: detail.appliedDefinitionText, sections: ["inputs", "secrets"] }] : []}
    />
  );
}

/** Advanced: the workflow, its stages and the last deploy; policy and agent labels; the YAML (in the panel). */
function Definition({ model, mode }: { model: ServiceModel; mode: "panel" | "page" }) {
  const { detail, service } = model;
  if (!detail) return null;
  return (
    <>
      <DetailSection
        title="Workflow"
        advanced
        end={mode === "panel" && detail.definitionText !== null ? <ViewYamlButton small file={detail.definitionFile} text={detail.definitionText} issues={detail.issues} /> : undefined}
      >
        <KeyValue
          items={[
            { term: "Workflow", value: <WorkflowLabel workflow={service.workflow} /> },
            ...detail.stages.map((stage) => ({ term: stage.name, value: <span className="mono small">{stage.executor}</span> })),
            {
              term: "Last success",
              value: detail.appliedAt ? (
                <span>
                  <Commit commit={detail.appliedCommit} /> <RelativeTime value={detail.appliedAt} />
                </span>
              ) : (
                <span className="muted">Not deployed yet.</span>
              ),
            },
          ]}
        />
        {detail.stages.length === 0 ? <p className="muted small">The repository shows no stages for this service now.</p> : null}
      </DetailSection>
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
    </>
  );
}

/**
 * The service's sections in Deck's order: why it is not fine, its links, its credentials, its last runs; Advanced adds
 * its workflow, policy and (on the page) its definition. The panel stacks them; the page puts history on the right.
 */
export function ServiceSections({ model, mode }: { model: ServiceModel; mode: "panel" | "page" }) {
  const { advanced } = useViewPrefs();
  const { detail } = model;
  const issues = detail && detail.issues.length > 0 ? (
    <DetailSection title="Issues" count={detail.issues.length}>
      <div id="issues">
        <IssueList issues={detail.issues} />
      </div>
    </DetailSection>
  ) : null;
  const main: ReactNode[] = [
    <Why key="why" model={model} />,
    <Links key="links" model={model} />,
    <Credentials key="creds" model={model} />,
    issues,
    advanced && mode === "page" ? <Sheet key="sheet" model={model} /> : null,
  ];
  const side: ReactNode[] = [
    <Runs key="runs" model={model} mode={mode} />,
    mode === "page" ? <RecentChanges key="changes" resourceId={model.id} /> : null,
    advanced ? <Definition key="def" model={model} mode={mode} /> : null,
  ];
  if (mode === "panel") {
    return (
      <>
        {model.detailError && !detail ? <ErrorMessage error={model.detailError} title="The service's detail could not be loaded" /> : null}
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

/** A service's side panel on the Services list. */
export function ServicePanel({ row }: { row: ServiceRow }) {
  const loaded = useServiceModel(row.id, row);
  // The row is there, so the model is too; the detail fills in as it arrives.
  const model = loaded.model ?? { id: row.id, service: row.service, row, detail: undefined, detailError: loaded.error, checks: row.entry.checks };
  const s = shownState(row, model.service);
  return (
    <SidePanel
      title={row.service.name}
      tile={<ServiceIcon service={row.service} size="l" />}
      state={<StateMark status={s.status} label={s.label} />}
      sub={<ServiceWhere model={model} />}
      actions={<ServiceActions model={model} size="small" />}
    >
      <ServiceSections model={model} mode="panel" />
    </SidePanel>
  );
}
