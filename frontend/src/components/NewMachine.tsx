import { ArrowLeft, GitCommitHorizontal, Plus, RotateCcw, Search, SlidersHorizontal, Wand2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { changeRefusal, errorMessage } from "../api/client";
import { useDeploy, useDeployTargets, useNextVmid, useObserveInstallation, usePreviewDeploy, useVariables, useWorkflows } from "../api/queries";
import type { ChangePreview, DeployInstallation, DeployRequest, DeployTargets, SecretChoice, WorkflowSummary, WorkflowVersion } from "../api/types";
import { allocationOf, findNode, fitOrder, gib, GiB, machineRefusal, verdicts, type Want } from "../lib/capacity";
import { generators, majorOf, namePattern, newestPerMajor, readDeployHints, referenceOf, requiredByForm, valueAt } from "../lib/deploy";
import { nodeOffline } from "../lib/downNow";
import type { NodeEntry } from "../lib/inventory";
import { isObject, readUi, type JsonObject } from "../lib/jsonSchema";
import { useDownNow } from "../lib/labNow";
import { paths } from "../lib/paths";
import { useViewPrefs } from "../lib/viewPrefs";
import { Bar } from "./Bar";
import { Callout } from "./Callout";
import { CodeBlock } from "./CodeBlock";
import { Dialog } from "./Dialog";
import { DiffView } from "./DiffView";
import { IssueList } from "./IssueList";
import { KindTile, MachineTile } from "./KindTile";
import { Commit } from "./Mono";
import { SchemaForm, type FieldIssue } from "./SchemaForm";
import { StateMark } from "./StateMark";
import { ErrorMessage, Skeleton } from "./States";
import { FieldErrors, SecretField } from "./newMachine/fields";
import { isSystemKey } from "../lib/credentials";
import { labelsOf, schemaOf, secretNames, sizeFields, startingValue, type SecretState } from "./newMachine/form";

/** A VM Octopushy did not create, offered for attaching from its node: where it is, and what Proxmox calls it. */
export interface AttachTarget {
  /** The installation's address, such as home/pve01. */
  installation: string;
  host: string;
  vmid: string;
  name: string;
}

interface NewMachineProps {
  /** The node to put it on: a node's key (`NodeEntry.key`) or its id (`nodeId`). Without one, the best fit is chosen. */
  node?: string | null;
  /** The size to start from, such as the Nodes page's size check. */
  size?: Want | null;
}

/**
 * New machine, as a button that opens its dialog. The Machines page's head and a node's panel and page use it; with
 * `node` the dialog starts on that node.
 */
export function NewMachineButton({ node, size, small, primary, label = "New machine" }: NewMachineProps & { small?: boolean; primary?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`button${small ? " button--small" : ""}${primary ? " button--primary" : ""}`} onClick={() => setOpen(true)}>
        <Plus size={small ? 15 : 16} aria-hidden="true" />
        {label}
      </button>
      {open ? <NewMachineDialog node={node} size={size} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

type Step = "machine" | "details" | "review";

/**
 * The dialog that makes a new machine (or attaches one, or deploys a service on a machine): a short form first, the
 * workflow's whole form one click further, then the exact commit to review. A deploy is a change like any other: one
 * commit to the lab repository, synced at once, then the normal plan, approval and apply.
 * See docs/changes-from-the-ui.md.
 */
export function NewMachineDialog({ node, size, attach = null, service = false, onClose }: NewMachineProps & {
  attach?: AttachTarget | null;
  /** Start on a new service on a machine instead. */
  service?: boolean;
  onClose: () => void;
}) {
  const targets = useDeployTargets();
  const workflows = useWorkflows();
  const lab = useDownNow();
  const [kind, setKind] = useState<"machine" | "service">(service && !attach ? "service" : "machine");
  const title = attach ? `Attach VM ${attach.vmid}` : kind === "service" ? "New service" : "New machine";
  // The inventory that failed is said at once; waiting for it would show the skeleton for ever.
  const loading = targets.isPending || workflows.isPending || (!lab.ready && !lab.error);
  return (
    <Dialog open onClose={onClose} title={title} size="large">
      {lab.error ? (
        <ErrorMessage error={lab.error} title="The nodes could not be loaded" />
      ) : loading ? (
        <div className="stack">
          <Skeleton height={44} />
          <Skeleton height={120} />
          <Skeleton height={44} />
        </div>
      ) : !targets.data ? (
        <ErrorMessage error={targets.error} title="Where to deploy could not be loaded" />
      ) : !workflows.data ? (
        <ErrorMessage error={workflows.error} title="The workflows could not be loaded" />
      ) : (
        <NewMachineForm
          key={`${targets.data.baseCommit ?? "none"}-${kind}`}
          targets={targets.data}
          workflows={workflows.data.workflows}
          nodes={lab.nodes}
          kind={kind}
          setKind={setKind}
          attach={attach}
          start={node ?? null}
          size={size ?? null}
          reload={() => void targets.refetch()}
          reloading={targets.isFetching}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

interface Chosen {
  workflow: WorkflowSummary;
  version: WorkflowVersion;
  pinned: boolean;
}

interface Notice {
  kind: "warning" | "danger";
  title: string;
  text: string;
  nextVmid?: number | null;
  stale?: boolean;
  observe?: boolean;
}

/** A node in the dialog's list: whether a machine can go there, and if not, why. */
interface NodeChoice {
  node: NodeEntry;
  target: DeployInstallation | null;
  usable: boolean;
  reason: string | null;
}

function choicesOf(nodes: readonly NodeEntry[], targets: DeployTargets, attach: AttachTarget | null): NodeChoice[] {
  return nodes.map((node) => {
    const target = targets.installations.find((i) => i.address === node.installation.address) ?? null;
    const declared = target?.hosts.some((h) => h.name === node.host.name && h.declared) ?? false;
    const reason = !target
      ? "Not in the lab repository"
      : !target.managed
        ? (target.reason ?? "Observed only")
        : !declared
          ? "Not declared in installation.yaml"
          : attach && (attach.installation !== target.address || attach.host !== node.host.name)
            ? "The VM is on another node"
            : machineRefusal(node);
    return { node, target, usable: reason === null && !nodeOffline(node), reason };
  });
}

const machineWorkflow = (w: WorkflowSummary) => w.manages === "vm" || w.manages === "container";
/** The server makes VMs and services; a container is written in Git for now. */
const deployable = (w: WorkflowSummary, attach: boolean) => newestPerMajor(w).length > 0 && (attach ? w.manages === "vm" : w.manages !== "container");

function NewMachineForm({ targets, workflows, nodes, kind, setKind, attach, start, size, reload, reloading, onClose }: {
  targets: DeployTargets;
  workflows: WorkflowSummary[];
  nodes: NodeEntry[];
  kind: "machine" | "service";
  setKind: (kind: "machine" | "service") => void;
  attach: AttachTarget | null;
  start: string | null;
  size: Want | null;
  reload: () => void;
  reloading: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { advanced } = useViewPrefs();
  const nextVmid = useNextVmid();
  const preview = usePreviewDeploy();
  const deploy = useDeploy();
  const variables = useVariables();
  const observe = useObserveInstallation();
  const isService = kind === "service";

  const offered = workflows.filter((w) => (isService ? w.manages === "service" : machineWorkflow(w)));
  const firstUsable = offered.find((w) => deployable(w, Boolean(attach))) ?? null;
  const choices = useMemo(() => choicesOf(nodes, targets, attach), [nodes, targets, attach]);
  const startNode = useMemo(() => {
    if (attach) return choices.find((c) => c.target?.address === attach.installation && c.node.host.name === attach.host) ?? null;
    const named = start ? (nodes.find((n) => n.key === start) ?? findNode(nodes, start)) : undefined;
    return choices.find((c) => c.node === named && c.usable) ?? null;
  }, [attach, choices, nodes, start]);

  const initial = firstUsable ? { workflow: firstUsable, version: newestPerMajor(firstUsable)[0]!, pinned: false } : null;
  const [step, setStep] = useState<Step>("machine");
  const [chosen, setChosen] = useState<Chosen | null>(initial);
  const [value, setValue] = useState<JsonObject>(() => (initial ? sized(startingValue(initial.version), initial.version, size) : {}));
  const [nodeKey, setNodeKey] = useState<string | null>(startNode?.node.key ?? null);
  const [picked, setPicked] = useState(Boolean(startNode));
  const [guest, setGuest] = useState("");
  const [name, setName] = useState(attach?.name ?? "");
  const [vmid, setVmid] = useState(attach?.vmid ?? "");
  // What the last ask for a free VMID said, for the installation it was asked of.
  const [vmidAnswer, setVmidAnswer] = useState<{ installation: string; problem: string | null } | null>(null);
  const [template, setTemplate] = useState(() => (initial ? (readDeployHints(initial.version.ui).template ?? "") : ""));
  const [yamlErrors, setYamlErrors] = useState<string[]>([]);
  const [secrets, setSecrets] = useState<Record<string, SecretState>>({});
  const [accessUser, setAccessUser] = useState(() => (initial ? (readDeployHints(initial.version.ui).accessUser ?? "") : ""));
  // The access keys as typed by hand; null follows the name and the node.
  const [typedHostKey, setHostKey] = useState<string | null>(null);
  const [typedSshKey, setSshKey] = useState<string | null>(null);
  /** Each secret's labels and agent name as last made from the form: one still equal to it was not typed by hand. */
  const madeSecrets = useRef<Record<string, Pick<SecretState, "labels" | "agentName">>>({});
  const [approve, setApprove] = useState(false);
  const [issues, setIssues] = useState<FieldIssue[]>([]);
  const [reviewed, setReviewed] = useState<ChangePreview | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [needSecrets, setNeedSecrets] = useState(false);

  const version = chosen?.version ?? null;
  const hints = useMemo(() => readDeployHints(version?.ui), [version]);
  const ui = useMemo(() => readUi(version?.ui), [version]);
  const schema = useMemo(() => (version ? schemaOf(version) : {}), [version]);
  const fields = sizeFields(version);
  const hardware = isObject(value.hardware) ? value.hardware : {};
  const cores = typeof hardware.cores === "number" ? hardware.cores : 0;
  const memoryMiB = typeof hardware.memory === "number" ? hardware.memory : 0;
  // The memory as typed, while it still stands for the size in the form: formatting the number back would turn "1." into
  // "1", so "1.5" could not be typed. A size set elsewhere (a workflow's defaults, the whole form) shows formatted.
  const [memoryText, setMemoryText] = useState<{ text: string; mib: number } | null>(null);
  const memoryShown = memoryText && memoryText.mib === memoryMiB ? memoryText.text : memoryMiB ? String(Math.round((memoryMiB / 1024) * 100) / 100) : "";
  const want: Want | null = fields.cores && fields.memory && cores > 0 && memoryMiB > 0 ? { cores, memoryGiB: memoryMiB / 1024 } : null;

  // Until a node is picked by hand, the one that fits best: an online, managed node, never one that cannot take it.
  const usableNodes = choices.filter((c) => c.usable).map((c) => c.node);
  const auto = want ? (fitOrder(usableNodes, want).find((r) => r.fits) ?? fitOrder(usableNodes, want)[0])?.node : usableNodes[0];
  const current = isService ? null : ((picked || attach ? choices.find((c) => c.node.key === nodeKey) : null)?.node ?? auto ?? null);
  const currentChoice = choices.find((c) => c.node === current) ?? null;
  const target = isService
    ? (targets.installations.find((i) => i.guests.some((g) => g.address === guest)) ?? null)
    : (currentChoice?.target ?? null);
  const installation = target?.address ?? "";
  const host = current?.host.name ?? "";
  const address = isService ? `${guest}/${name}` : `${installation}/${name}`;
  // Where the new resource's store keys go, as the server generates them: proxmox/<installation>/<guest>[/<service>], no lab.
  const keyPrefix = `proxmox/${address.slice(address.indexOf("/") + 1)}`;
  // A workflow that installs Octopushy's own host key needs none, where the installation is set up for snippet uploads. An
  // attached VM always needs one, and a key to log in with: Octopushy made neither.
  const hostKey = typedHostKey ?? (version?.setup && (attach || !version.managedHostKey) ? `${keyPrefix}/host-key` : "");
  const sshKey = typedSshKey ?? (version?.setup && attach ? `${keyPrefix}/ssh-key` : "");
  const blocked = targets.blockedReason;
  const busy = preview.isPending || deploy.isPending;
  const issueAt = (pointer: string) => issues.filter((i) => i.pointer === pointer || i.pointer.startsWith(`${pointer}/`));

  // A new installation proposes its next free VMID when the workflow asks for it; an attach keeps the VM's own.
  const proposeVmid = (address: string, from = hints.vmid?.from ?? null) => {
    if (!address) return;
    nextVmid.mutate(
      { installation: address, from },
      {
        onSuccess: (next) => {
          // Without a recent, complete observation, no number is offered: the problem says what to do.
          setVmidAnswer({ installation: address, problem: next.problem ?? null });
          setVmid(next.vmid === null ? "" : String(next.vmid));
        },
      },
    );
  };
  const vmidProblem = vmidAnswer?.installation === installation ? vmidAnswer.problem : (target?.vmidProblem ?? null);
  const wantsVmid = !isService && !attach && hints.vmid?.generate === generators.nextVmid;
  const vmidFrom = hints.vmid?.from ?? null;
  useEffect(() => {
    if (!installation) return;
    if (wantsVmid) proposeVmid(installation, vmidFrom);
    // Asked again only when the installation or the workflow's hint changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installation, wantsVmid, vmidFrom]);

  const chooseWorkflow = (workflow: WorkflowSummary, picked: WorkflowVersion, pinned: boolean) => {
    const changed = chosen?.version.id !== picked.id || chosen.version.version !== picked.version;
    setChosen({ workflow, version: picked, pinned });
    if (changed) {
      // A new workflow is a new form: its defaults, its secrets, its hints. The size typed in stays where it can.
      setValue(sized(startingValue(picked), picked, want ?? size));
      setSecrets({});
      setTemplate(readDeployHints(picked.ui).template ?? "");
      setAccessUser(readDeployHints(picked.ui).accessUser ?? "");
      setReviewed(null);
      setIssues([]);
    }
  };

  const setSize = (field: "cores" | "memory", text: string) => {
    const number = Number.parseFloat(text.replace(",", "."));
    const rounded = field === "cores" ? Math.round(number) : Math.round(number * 1024);
    const next = Number.isFinite(rounded) && rounded > 0 ? rounded : 0;
    if (field === "memory") setMemoryText({ text, mib: next });
    setValue((v) => ({ ...v, hardware: { ...(isObject(v.hardware) ? v.hardware : {}), [field]: next } }));
  };

  /** Whether a secret must be given: the workflow requires it, or the form chose what needs it. */
  const isRequired = (secret: string) => Boolean(version?.secrets.includes(secret)) || requiredByForm(hints.secrets[secret], value);

  /**
   * The secrets' state: generated where the workflow asks, labels and name from the form or the lab. Made the first time,
   * and made again each time after for what was not typed by hand, so a name or a node changed since is followed.
   */
  const settleSecrets = (): Record<string, SecretState> => {
    if (!version) return secrets;
    const next: Record<string, SecretState> = {};
    for (const secret of secretNames(version, hints)) {
      const hint = hints.secrets[secret] ?? {};
      const formLabels = valueAt(value, hint.labels);
      const formName = valueAt(value, hint.name);
      const made = {
        labels: (Array.isArray(formLabels) ? formLabels.filter((l): l is string => typeof l === "string") : (target?.agentLabels ?? [])).join(", "),
        agentName: typeof formName === "string" && formName ? formName : name,
      };
      const held = secrets[secret];
      const before = madeSecrets.current[secret];
      next[secret] = held
        ? { ...held, labels: held.labels === before?.labels ? made.labels : held.labels, agentName: held.agentName === before?.agentName ? made.agentName : held.agentName }
        : { mode: hint.generate ? "generate" : version.secrets.includes(secret) || requiredByForm(hint, value) ? "store" : "none", store: "", ...made };
      madeSecrets.current[secret] = made;
    }
    setSecrets(next);
    return next;
  };

  const secretsReady = (state: Record<string, SecretState>) =>
    Object.entries(state).every(([secret, s]) => (s.mode === "store" ? s.store.trim().length > 0 : s.mode === "generate" || !isRequired(secret)));

  const unsettled = Object.entries(secrets)
    .filter(([secret, s]) => (s.mode === "store" ? !s.store.trim() : s.mode === "none" && isRequired(secret)))
    .map(([secret]) => secret);

  const request = (state: Record<string, SecretState>, overrides: Partial<DeployRequest> = {}): DeployRequest => {
    const choices: Record<string, SecretChoice> = {};
    for (const [secret, s] of Object.entries(state)) {
      if (s.mode === "store") choices[secret] = { store: s.store.trim() };
      else if (s.mode === "generate") {
        const generate = hints.secrets[secret]?.generate ?? "";
        choices[secret] = generate === generators.agentEnrollmentToken ? { generate, labels: labelsOf(s.labels), name: s.agentName.trim() || null } : { generate };
      }
    }
    const section = (key: string) => (isObject(value[key]) ? (value[key] as Record<string, unknown>) : null);
    const access = { hostKey, sshKey };
    return {
      kind: isService ? "create-service" : "create-guest",
      baseCommit: targets.baseCommit!,
      parent: isService ? guest : installation,
      name: name.trim(),
      workflow: referenceOf(version!, chosen!.pinned),
      ...(isService
        ? { inputs: section("inputs") }
        : {
            host,
            vmid: Number.parseInt(vmid, 10),
            template: attach ? null : template || null,
            hardware: section("hardware"),
            network: section("network"),
            inputs: section("inputs"),
            accessUser: version!.setup ? accessUser.trim() || null : null,
            hostKey: version!.setup ? access.hostKey.trim() || null : null,
            ...(attach ? { attach: true, sshKey: version!.setup ? access.sshKey.trim() || null : null } : {}),
          }),
      secrets: Object.keys(choices).length > 0 ? choices : null,
      approveAtDeploy: attach ? false : approve,
      reviewedRelease: reviewed?.reviewedRelease ?? null,
      reviewDigest: reviewed?.reviewDigest ?? null,
      ...overrides,
    };
  };

  const review = (overrides: Partial<DeployRequest> = {}) => {
    const state = settleSecrets();
    if (!secretsReady(state)) {
      setNeedSecrets(true);
      setStep("details");
      return;
    }
    setNeedSecrets(false);
    setNotice(null);
    setReviewed(null);
    setStep("review");
    preview.mutate(request(state, overrides), {
      onSuccess: (result) => {
        setIssues(result.fieldIssues);
        if (result.refused) {
          setNotice({ kind: "warning", title: "This would be refused now", text: result.refused, nextVmid: result.nextVmid });
          return;
        }
        if (!result.valid) setNotice({ kind: "danger", title: "It does not validate", text: "Fix what is marked, then review it again." });
        setReviewed(result);
      },
      onError: (e) => {
        const refusal = changeRefusal(e);
        if (refusal) setIssues(refusal.fieldIssues);
        setNotice({ kind: refusal?.reason === "stale" ? "warning" : "danger", title: "This cannot be deployed", text: errorMessage(e),
          nextVmid: refusal?.nextVmid, stale: refusal?.reason === "stale", observe: refusal?.reason === "vmids-unknown" });
      },
    });
  };

  const applyVmid = (next: number) => {
    setVmid(String(next));
    review({ vmid: next });
  };

  const commit = () => {
    setNotice(null);
    deploy.mutate(request(secrets), {
      onSuccess: (change) => {
        onClose();
        navigate(paths.change(change.id));
      },
      onError: (e) => {
        const refusal = changeRefusal(e);
        if (refusal) setIssues(refusal.fieldIssues);
        setNotice({
          kind: refusal?.reason === "stale" || refusal?.reason === "vmid-taken" ? "warning" : "danger",
          title: "Nothing was deployed",
          text: errorMessage(e),
          nextVmid: refusal?.nextVmid,
          stale: refusal?.reason === "stale",
          observe: refusal?.reason === "vmids-unknown",
        });
      },
    });
  };

  const observeNow = () => {
    if (target?.id) observe.mutate(target.id);
  };

  const nameOk = namePattern.test(name.trim());
  const whereReady = isService ? Boolean(guest) : Boolean(target?.managed) && Boolean(host) && Number.parseInt(vmid, 10) >= 100;
  const missing = !version
    ? "Choose a workflow."
    : !isService && !current
      ? "No node can take a new machine now."
      : isService && !guest
        ? "Choose the machine it runs on."
        : !name.trim()
          ? "Give it a name."
          : !nameOk
            ? "Lowercase letters, digits and hyphens, starting and ending with a letter or digit."
            : !isService && !(Number.parseInt(vmid, 10) >= 100)
              ? "It needs a VMID: set one under More options."
              : yamlErrors.length > 0
                ? "Fix the YAML under More options first."
                : null;
  const canReview = version !== null && nameOk && whereReady && yamlErrors.length === 0 && !blocked && !busy;

  const noticeBlock = notice ? (
    <Callout
      kind={notice.kind}
      title={notice.title}
      alert
      actions={
        notice.nextVmid ? (
          <button type="button" className="button" onClick={() => applyVmid(notice.nextVmid!)} disabled={busy}>
            <Wand2 size={15} aria-hidden="true" />
            Use VMID {notice.nextVmid} and review again
          </button>
        ) : notice.observe && target?.id ? (
          <button type="button" className="button" onClick={observeNow} disabled={observe.isPending}>
            <RotateCcw size={15} aria-hidden="true" />
            {observe.isPending ? "Asking…" : `Observe ${installation} now`}
          </button>
        ) : notice.stale ? (
          <button type="button" className="button" onClick={reload} disabled={reloading}>
            <RotateCcw size={15} aria-hidden="true" />
            Start again from the head
          </button>
        ) : undefined
      }
    >
      {notice.text}
    </Callout>
  ) : null;

  const vmidProblemLine = vmidProblem ? (
    <span className="field__error" role="alert">
      {vmidProblem}{" "}
      {target?.id ? (
        <button type="button" className="link-button" onClick={observeNow} disabled={observe.isPending}>
          {observe.isSuccess ? "Observation asked for; try Next free in a moment" : observe.isPending ? "Asking…" : "Observe now"}
        </button>
      ) : null}
    </span>
  ) : null;

  const vmidField = (
    <div className="field">
      <label htmlFor="nm-vmid">VMID</label>
      <div className="inline-form">
        <input id="nm-vmid" className="input--narrow mono" inputMode="numeric" value={vmid} onChange={(e) => setVmid(e.target.value.replace(/\D/g, ""))}
          aria-invalid={issueAt("/vmid").length > 0} readOnly={attach !== null} />
        {attach ? null : (
          <button type="button" className="button" onClick={() => proposeVmid(installation)} disabled={nextVmid.isPending || !installation}>
            <Wand2 size={15} aria-hidden="true" />
            {nextVmid.isPending ? "Finding…" : "Next free"}
          </button>
        )}
      </div>
      <span className="field__hint">
        {attach
          ? `The VM Proxmox shows at this VMID on ${attach.host}. Nothing else may hold it; that is checked again when committed.`
          : `${wantsVmid ? "The next free VMID, proposed by the workflow. " : ""}Free means not observed anywhere on ${installation || "the installation"}, not declared, and not held by another deploy. It is checked again when deployed.`}
      </span>
      {vmidProblemLine}
      <FieldErrors issues={issueAt("/vmid")} />
    </div>
  );

  const nameField = (
    <div className="field">
      <label htmlFor="nm-name">Name</label>
      <input id="nm-name" className="mono" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={issueAt("/name").length > 0}
        aria-describedby="nm-name-hint" autoComplete="off" spellCheck={false} data-autofocus={attach ? undefined : true} />
      <span className="field__hint" id="nm-name-hint">
        {name && (installation || guest) ? <span className="mono">{address}</span> : "Its folder and its id: lowercase letters, digits and hyphens."}
      </span>
      <FieldErrors issues={issueAt("/name")} />
    </div>
  );

  const footer = (children: ReactNode) => <div className="nm__foot">{children}</div>;

  if (step === "machine") {
    const fit = want ? verdicts(choices.filter((c) => c.reason === null).map((c) => c.node), want) : null;
    return (
      <div className="nm">
        {blocked ? <Callout kind="warning" title="Nothing can be deployed now">{blocked}</Callout> : null}
        {noticeBlock}
        <fieldset className="nm__group">
          <legend className="nm__label">Workflow</legend>
          {offered.length === 0 ? (
            <p className="muted">No workflow is released yet. See System, Repository for the workflows source.</p>
          ) : (
            <div className="nm__tpls">
              {offered.map((w) => {
                const usable = deployable(w, Boolean(attach));
                const newest = newestPerMajor(w)[0];
                return (
                  <label key={w.id} className="nm__tpl" data-disabled={!usable || undefined}>
                    <input type="radio" name="nm-workflow" className="visually-hidden" checked={chosen?.workflow.id === w.id} disabled={!usable}
                      onChange={() => chooseWorkflow(w, newest!, false)} />
                    {w.manages === "service" ? <KindTile kind="service" size="m" /> : <MachineTile type={w.manages === "container" ? "container" : "vm"} size="m" />}
                    <span className="nm__tid">
                      <span className="nm__tname">{w.id}</span>
                      <span className="nm__tsub">
                        {w.manages === "service" ? "Service" : w.manages === "container" ? "Container" : "VM"}
                        {newest ? ` · ${newest.version}` : ""}
                        {!usable ? (w.manages === "container" ? " · in Git for now" : newest ? " · not for an attach" : " · no usable release") : ""}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>

        <div className={isService ? "nm__row" : "nm__row nm__row--3"}>
          {nameField}
          {!isService && fields.cores ? (
            <div className="field">
              <label htmlFor="nm-cores">Cores</label>
              <input id="nm-cores" inputMode="numeric" autoComplete="off" value={cores || ""} onChange={(e) => setSize("cores", e.target.value)} />
            </div>
          ) : null}
          {!isService && fields.memory ? (
            <div className="field">
              <label htmlFor="nm-memory">Memory, GiB</label>
              <input id="nm-memory" inputMode="decimal" autoComplete="off" value={memoryShown}
                onChange={(e) => setSize("memory", e.target.value)} />
            </div>
          ) : null}
        </div>

        {isService ? (
          <div className="field">
            <label htmlFor="nm-guest">Machine</label>
            <select id="nm-guest" value={guest} onChange={(e) => setGuest(e.target.value)}>
              <option value="">Choose a machine</option>
              {targets.installations.filter((i) => i.managed).map((i) => (
                <optgroup key={i.address} label={i.name}>
                  {i.guests.map((g) => (
                    <option key={g.address} value={g.address}>
                      {g.name}
                      {g.workflow ? ` (${g.workflow})` : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
        ) : (
          <fieldset className="nm__group">
            <legend className="nm__label">Node</legend>
            <div className="nm__nodes">
              {(want
                ? fitOrder(choices.map((c) => c.node), want).map((r) => choices.find((c) => c.node === r.node)!)
                : [...choices].sort((a, b) => Number(b.usable) - Number(a.usable))
              ).map((c) => {
                const v = fit?.get(c.node.key);
                const offline = nodeOffline(c.node);
                return (
                  <label key={c.node.key} className="nm__node" data-disabled={!c.usable || undefined}>
                    <input type="radio" name="nm-node" className="visually-hidden" checked={current === c.node} disabled={!c.usable}
                      onChange={() => {
                        setNodeKey(c.node.key);
                        setPicked(true);
                      }} />
                    <KindTile kind="node" size="s" />
                    <span className="nm__name">{c.node.host.name}</span>
                    <span className="nm__verdict">
                      {offline ? (
                        <StateMark status="offline" variant="quiet" />
                      ) : c.reason ? (
                        <span className="nm__reason">{c.reason}</span>
                      ) : v ? (
                        <StateMark status={v.status} label={v.label} variant={v.status === "up" && !v.best ? "quiet" : "plain"} />
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {current ? <Capacity node={current} want={want} /> : null}
        {!isService && advanced ? <div className="nm__row">{vmidField}</div> : vmidProblemLine}

        {attach ? null : (
          <button type="button" className="link-button nm__switch" onClick={() => setKind(isService ? "machine" : "service")}>
            {isService ? "A new machine instead" : "A new service on a machine instead"}
          </button>
        )}

        {footer(
          <>
            {missing && name ? <span className="nm__missing">{missing}</span> : null}
            <button type="button" className="button nm__cancel" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="button" disabled={!version} onClick={() => { settleSecrets(); setStep("details"); }}>
              <SlidersHorizontal size={15} aria-hidden="true" />
              More options
            </button>
            <button type="button" className="button button--primary" disabled={!canReview} onClick={() => review()}>
              <Search size={15} aria-hidden="true" />
              Review
            </button>
          </>,
        )}
      </div>
    );
  }

  if (step === "details" && version && chosen) {
    const majors = newestPerMajor(chosen.workflow);
    return (
      <div className="nm">
        {noticeBlock}
        {needSecrets && unsettled.length > 0 ? (
          <Callout kind="warning" title={unsettled.length === 1 ? "A secret needs a store key" : "Some secrets need a store key"}>
            Choose a key in the store for <span className="mono">{unsettled.join(", ")}</span>, under Secrets below.
          </Callout>
        ) : null}
        <div className="nm__row nm__row--3">
          <div className="field">
            <label htmlFor="nm-major">Release</label>
            <select id="nm-major" value={String(majorOf(version.version))}
              onChange={(e) => chooseWorkflow(chosen.workflow, majors.find((v) => String(majorOf(v.version)) === e.target.value)!, chosen.pinned)}>
              {majors.map((v) => (
                <option key={v.version} value={String(majorOf(v.version))}>
                  @{majorOf(v.version)} (newest {v.version})
                </option>
              ))}
            </select>
            <span className="field__hint mono">{referenceOf(version, chosen.pinned)}</span>
          </div>
          <label className="checkbox nm__pin">
            <input type="checkbox" checked={chosen.pinned} onChange={(e) => chooseWorkflow(chosen.workflow, version, e.target.checked)} />
            <span>Pin @{version.version}</span>
          </label>
        </div>
        {isService ? null : (
          <div className="nm__row">
            {vmidField}
            {targets.templates.length > 0 && !attach ? (
              <div className="field">
                <label htmlFor="nm-template">Template</label>
                <select id="nm-template" value={template} onChange={(e) => setTemplate(e.target.value)}>
                  <option value="">None</option>
                  {targets.templates.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <FieldErrors issues={issueAt("/template")} />
              </div>
            ) : null}
          </div>
        )}
        <FieldErrors issues={issueAt("/host")} />
        <section className="nm__part" aria-label="Form">
          <h3 className="nm__label">Form</h3>
          {!isObject(version.inputs) ? <p className="muted small">This workflow has no inputs schema, so each section is edited as YAML.</p> : null}
          <SchemaForm schema={schema} ui={ui} value={value} onChange={setValue} issues={issues.filter((i) => /^\/(hardware|network|inputs)(\/|$)/.test(i.pointer))}
            onYamlErrors={setYamlErrors} />
        </section>
        <section className="nm__part" aria-label="Secrets">
          <h3 className="nm__label">Secrets</h3>
          <p className="muted small">
            Values live in the variable store, never in Git. The definition names the store key. A generated value is made when you deploy, is not shown
            here, and is deleted again if nothing is committed.
          </p>
          {Object.keys(secrets).length === 0 ? <p className="small">This workflow takes no secrets.</p> : null}
          {Object.entries(secrets).map(([secret, state]) => (
            <SecretField key={secret} secret={secret} state={state} required={isRequired(secret)} hint={hints.secrets[secret] ?? {}}
              keys={(variables.data?.entries ?? []).map((v) => v.key).filter((k) => !isSystemKey(k))} storeKey={`${keyPrefix}/${secret}`}
              issues={issueAt(`/secrets/${secret}`)} onChange={(next) => setSecrets((s) => ({ ...s, [secret]: next }))} />
          ))}
          {version.setup ? (
            <fieldset className="field">
              <legend>Access for the setup stage</legend>
              <div className="form__row">
                <div className="field">
                  <label htmlFor="nm-access-user">Login</label>
                  <input id="nm-access-user" className="mono" value={accessUser} onChange={(e) => setAccessUser(e.target.value)} />
                  <span className="field__hint">
                    {attach ? "The user the setup stage logs in as, with the key below." : "The user the setup stage logs in as. Octopushy makes and installs its own key for this machine."}
                  </span>
                </div>
                {attach ? (
                  <div className="field">
                    <label htmlFor="nm-ssh-key">SSH key, as a store key</label>
                    <input id="nm-ssh-key" className="mono" value={sshKey} onChange={(e) => setSshKey(e.target.value)} aria-invalid={issueAt("/sshKey").length > 0} />
                    <span className="field__hint">A secret: the private key that logs in to the VM. Octopushy installs no key on a VM it did not create.</span>
                    <FieldErrors issues={issueAt("/sshKey")} />
                  </div>
                ) : null}
                <div className="field">
                  <label htmlFor="nm-host-key">Host key, as a store key</label>
                  <input id="nm-host-key" className="mono" value={hostKey} onChange={(e) => setHostKey(e.target.value)} aria-invalid={issueAt("/hostKey").length > 0} />
                  <span className="field__hint">
                    {attach
                      ? "A plain entry: the VM's own SSH host key, read from its console. Setup connects to it and nothing else."
                      : version.managedHostKey
                        ? "Leave it empty: this workflow gives the machine a host key of Octopushy's, delivered when it is created and pinned on its own. That needs the installation to list the machine's host under snippets.hosts; validation says if it does not."
                        : "A plain entry you set from the machine's console after its first boot. Setup waits for it: Octopushy never scans a host."}
                  </span>
                  <FieldErrors issues={issueAt("/hostKey")} />
                </div>
              </div>
            </fieldset>
          ) : null}
        </section>
        {footer(
          <>
            {missing ? <span className="nm__missing">{missing}</span> : null}
            <button type="button" className="button" onClick={() => setStep("machine")}>
              <ArrowLeft size={15} aria-hidden="true" />
              Back
            </button>
            <button type="button" className="button button--primary" disabled={!canReview} onClick={() => review()}>
              <Search size={15} aria-hidden="true" />
              Review
            </button>
          </>,
        )}
      </div>
    );
  }

  // The review: the exact commit, then deploy.
  return (
    <div className="nm">
      {noticeBlock}
      {preview.isPending ? (
        <div className="stack">
          <Skeleton height={60} />
          <Skeleton height={160} />
        </div>
      ) : reviewed && version ? (
        <>
          <p className="small">
            <span className="mono">{referenceOf(version, chosen!.pinned)}</span> as <span className="mono">{address}</span>
            {isService ? null : (
              <>
                {" "}
                on <span className="mono">{host}</span>, VMID <span className="mono">{vmid}</span>
              </>
            )}
            . Deploying writes this commit to the lab repository as you, loaded at <Commit commit={targets.baseCommit} />, syncs it at once, and the
            normal process runs: plan, approval, apply.
          </p>
          <CodeBlock code={reviewed.message} label="Commit message" copy={false} wrap />
          {reviewed.generated && reviewed.generated.length > 0 ? (
            <div className="stack stack--small">
              <h3 className="nm__label">Generated when you deploy</h3>
              <ul className="plain-list small">
                {reviewed.generated.map((g) => (
                  <li key={g.key}>
                    <span className="mono">{g.secret}</span>: {g.detail}, stored as <span className="mono">{g.key}</span>. Not shown here.
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <DiffView diff={reviewed.diff} label="The exact files that will be committed" />
          {reviewed.issues.length > 0 ? (
            <div className="stack stack--small">
              <h3 className="nm__label">{reviewed.valid ? "Warnings" : "What the validation found"}</h3>
              <IssueList issues={reviewed.issues} />
            </div>
          ) : null}
          {attach ? (
            <p className="muted small">Once this is synced, attach it on the machine's page: that verifies the VM, turns its protection on and binds the machine to it.</p>
          ) : reviewed.valid && !reviewed.refused ? (
            <label className="checkbox">
              <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />
              <span className="stack stack--tiny">
                <span>Approve the plan in the same click</span>
                <span className="field__hint">
                  Approves the first plan of this deploy as you, only if it does nothing but create, is of this commit, and every check an approval meets
                  holds. Otherwise it waits for your approval and says why. It never covers a later plan, a retire or a deletion.
                </span>
              </span>
            </label>
          ) : null}
        </>
      ) : null}
      {footer(
        <>
          <button type="button" className="button" onClick={() => setStep(reviewed && !reviewed.valid ? "details" : "machine")} disabled={deploy.isPending}>
            <ArrowLeft size={15} aria-hidden="true" />
            {reviewed && !reviewed.valid ? "Back to the form" : "Back"}
          </button>
          <button type="button" className="button button--primary" onClick={commit}
            disabled={!reviewed || !reviewed.valid || Boolean(reviewed.refused) || deploy.isPending || Boolean(blocked)}>
            <GitCommitHorizontal size={15} aria-hidden="true" />
            {deploy.isPending ? "Deploying…" : attach ? "Commit the attach" : approve ? "Deploy and approve" : "Deploy"}
          </button>
        </>,
      )}
    </div>
  );
}

/** The form's value with the size given, where the workflow's form has cores and memory. */
function sized(value: JsonObject, version: WorkflowVersion, size: Want | null): JsonObject {
  const f = sizeFields(version);
  if (!size || (!f.cores && !f.memory)) return value;
  const hardware = { ...(isObject(value.hardware) ? value.hardware : {}) };
  if (f.cores) hardware.cores = size.cores;
  if (f.memory) hardware.memory = Math.round(size.memoryGiB * 1024);
  return { ...value, hardware };
}

/** The chosen node's room: what its machines were given, and what this one adds. */
function Capacity({ node, want }: { node: NodeEntry; want: Want | null }) {
  const a = allocationOf(node);
  const cores = node.host.maxCpu;
  const memory = node.host.maxMemoryBytes;
  if (cores === null || memory === null) {
    return <p className="nm__cap muted small">Proxmox has not reported {node.host.name}'s cores and memory yet.</p>;
  }
  const addCores = want?.cores ?? 0;
  const addMemory = (want?.memoryGiB ?? 0) * GiB;
  const line = (label: string, used: string, after: string, of: string, bar: ReactNode) => (
    <div className="nm__meter">
      <span>{label}</span>
      {bar}
      <b>
        {want ? (
          <>
            {used} → {after}
          </>
        ) : (
          used
        )}
        <span className="nm__of"> of {of}</span>
      </b>
    </div>
  );
  return (
    <section className="nm__cap" aria-label={`Room on ${node.host.name}`}>
      <div className="nm__label">On {node.host.name}</div>
      {line("Cores", String(a.cores), String(a.cores + addCores), String(cores), <Bar used={a.cores} total={cores} add={addCores} soft />)}
      {line("Memory", gib(a.memoryBytes), gib(a.memoryBytes + addMemory), `${gib(memory)} GiB`, <Bar used={a.memoryBytes} total={memory} add={addMemory} />)}
    </section>
  );
}
