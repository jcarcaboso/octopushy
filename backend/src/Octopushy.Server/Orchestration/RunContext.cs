using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace Octopushy.Server.Orchestration;

/// <summary>
/// What a run's steps, or an observation, are built from, fixed when they are created. It names secrets by their
/// store keys and never holds their values.
/// </summary>
public sealed record RunContext
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public required string Address { get; init; }

    /// <summary>
    /// Which kind of run this is, one of <see cref="RunKinds"/>, set by <see cref="RunFactory"/>. Never null once
    /// <see cref="Parse"/> has read it: a run made before the kind was stored gets it inferred there. Null in an observation's
    /// context as it is built, which is no run.
    /// </summary>
    public string? Kind { get; init; }

    /// <summary>The lab repository's commit the run was built from.</summary>
    public string? Commit { get; init; }

    /// <summary>The workflow the run executes: which one, at which version, and the commit its files come from.</summary>
    public WorkflowContext? Workflow { get; init; }

    public IReadOnlyList<string> AgentLabels { get; init; } = [];

    public string AgentLabelsSetBy { get; init; } = "default";

    /// <summary>The Proxmox host the run acts on, as <c>lab/installation/host</c>.</summary>
    public string? HostKey { get; init; }

    public int? HostLimit { get; init; }

    public PolicyContext? Policy { get; init; }

    public OpenTofuContext? OpenTofu { get; init; }

    /// <summary>What a configure run runs. It reaches the guest over SSH, so it never uses <see cref="Proxmox"/>'s credentials.</summary>
    public AnsibleContext? Ansible { get; init; }

    public required ProxmoxContext Proxmox { get; init; }

    /// <summary>Semantic credential roles mapped to store keys; the builder selects the wire alias.</summary>
    public Dictionary<string, string> Secrets { get; init; } = [];

    /// <summary>Optional versions declared in Git; candidates require promotion before use.</summary>
    public Dictionary<string, int> RequestedSecretVersions { get; init; } = [];

    /// <summary>Exact versions fixed before the first attempt. Never contains secret values.</summary>
    public Dictionary<string, int> SecretVersions { get; init; } = [];

    public bool SecretBindingsPinned { get; set; }

    /// <summary><c>proxmox</c> or <c>none</c>.</summary>
    public string Verify { get; init; } = "proxmox";

    /// <summary>
    /// The commit that deleted the guest's folder, when this retire run removes a guest whose
    /// definition disappeared. The run itself is built from the last revision that defined it.
    /// </summary>
    public string? DefinitionRemovedIn { get; init; }

    /// <summary>Whether Octopushy's own key goes to this guest with the keys it declares.</summary>
    public bool ManagedAccess { get; init; }

    /// <summary>
    /// Whether the verify step reads the SSH host keys Proxmox logged when it created this container, to pin its Ansible
    /// work to them. See <see cref="Definitions.ContainerHostKey"/>.
    /// </summary>
    public bool ContainerHostKey { get; init; }

    /// <summary>
    /// The principal a container's provision apply was sent with, <c>user@realm!token</c>, recorded as it is sent: who
    /// Proxmox names as the owner of the create task. Not secret.
    /// </summary>
    public string? ApplyPrincipal { get; init; }

    /// <summary>The verify attempt that was asked for a container's host keys, and which creation it was asked about.</summary>
    public HostKeysRequestContext? HostKeysRequest { get; init; }

    /// <summary>
    /// Whether the guest's host key is Octopushy's: a configure, rotation or pipeline run then pins the public half of the
    /// version an apply delivered last, instead of a store entry. See <see cref="Store.GuestHostCredentials"/>.
    /// </summary>
    public bool ManagedHostKey { get; init; }

    /// <summary>
    /// Where a provision run uploads the guest's snippet, for a guest whose host key is Octopushy's. Only such a run
    /// binds the snippet roles: <see cref="SecretNames.GuestHostKey"/> to its plan, <see cref="SecretNames.SnippetsKey"/>
    /// and <see cref="SecretNames.SnippetsHostKey"/> to its apply.
    /// </summary>
    public SnippetsContext? Snippets { get; init; }

    /// <summary>Why this run's plan was made again with another host key, shown on the plan once the new one is made.</summary>
    public string? HostKeyReplan { get; init; }

    /// <summary>
    /// A pipeline run's stages, in order. Each names one <see cref="OpenTofu"/> or <see cref="Ansible"/>,
    /// and a step of the stage sees the context <see cref="ForStage"/> makes. In <see cref="Secrets"/> and
    /// its version maps, the roles of a stage are written <c>stage/role</c>, so two stages can bind the
    /// same extra var to different keys and the run still pins them all at once.
    /// </summary>
    public IReadOnlyList<StageContext>? Stages { get; init; }

    /// <summary>The stage this is the view of, from <see cref="ForStage"/>.</summary>
    public string? Stage { get; init; }

    /// <summary>The guest a pipeline run's service is on, whose SSH key its stages log in with.</summary>
    public Guid? GuestResourceId { get; init; }

    /// <summary>The versions a rotation of the guest's key works with.</summary>
    public AccessRotationContext? AccessRotation { get; init; }

    /// <summary>The time a scheduled run was for, which its limit is counted from.</summary>
    public DateTimeOffset? ScheduledFor { get; init; }

    /// <summary>
    /// What the guest's last successful configure run prepared, as it was when this run was made, so the run's
    /// preview can be compared with it later. Shown only: it is never sent to an agent, and no manifest or approval
    /// document names it. Null when the guest had none, and in a run made before it was kept.
    /// </summary>
    public JsonNode? PreviousPrepared { get; init; }

    /// <summary>
    /// The images a service's compose file names at this run's commit and at the commit last applied for the service,
    /// as they were when this run was made. Shown only, like <see cref="PreviousPrepared"/>: it is never sent to an agent,
    /// and no manifest, approval document or hash names it. Null for anything but a service with a readable compose file,
    /// and in a run made before it was kept.
    /// </summary>
    public ComposeImagesContext? ComposeImages { get; init; }

    /// <summary>
    /// The commits a configure run's <see cref="AnsibleContext.ChangedFiles"/> were found between, so the run's page can show
    /// the repository's text that changed. Shown only, like <see cref="PreviousPrepared"/>: it is never sent to an agent, and
    /// no manifest, approval document or hash names it. Null when nothing was applied to the guest before, and in a run made
    /// before it was kept.
    /// </summary>
    public RepositoryChangesContext? RepositoryChanges { get; init; }

    /// <summary>A role as a pipeline run records it.</summary>
    public static string StageRole(string stage, string role) => $"{stage}/{role}";

    /// <summary>A stage's role, or any other, without its stage.</summary>
    public static string BareRole(string role) => role[(role.IndexOf('/') + 1)..];

    /// <summary>What a step of the stage sees: its own tool and only its own secrets, under their usual names.</summary>
    public RunContext ForStage(string name)
    {
        var stage = Stages?.SingleOrDefault(s => s.Name == name)
            ?? throw new InvalidOperationException($"The run has no stage {name}.");
        var prefix = StageRole(name, "");
        Dictionary<string, T> Own<T>(Dictionary<string, T> all) where T : notnull =>
            all.Where(p => p.Key.StartsWith(prefix, StringComparison.Ordinal)).ToDictionary(p => p.Key[prefix.Length..], p => p.Value, StringComparer.Ordinal);
        return this with
        {
            Stages = null,
            Stage = name,
            OpenTofu = stage.OpenTofu,
            Ansible = stage.Ansible,
            Secrets = Own(Secrets),
            RequestedSecretVersions = Own(RequestedSecretVersions),
            SecretVersions = Own(SecretVersions),
        };
    }

    /// <summary>What a step's work sees: <see cref="ForStage"/> of a stage's step, and otherwise the whole run.</summary>
    public RunContext ForStep(Data.Step? step) => step?.Stage is { } stage ? ForStage(stage) : this;

    public string Serialize() => JsonSerializer.Serialize(this, Json);

    /// <summary>Reads a stored context. One stored before its run's kind was gives it the kind <see cref="InferKind"/> finds.</summary>
    public static RunContext Parse(string json)
    {
        var context = JsonSerializer.Deserialize<RunContext>(json, Json) ?? throw new InvalidOperationException("The run has no context.");
        return context.Kind is null ? context with { Kind = InferKind(context) } : context;
    }

    /// <summary>
    /// The kind of a run stored before <see cref="Kind"/> was, from the tools its context names, as the engine told them apart
    /// then: stages make a pipeline, Ansible a configure run, and anything else a provision run. The only place it is inferred.
    /// </summary>
    private static string InferKind(RunContext context) =>
        context.Stages is not null ? RunKinds.Pipeline : context.Ansible is not null ? RunKinds.Configure : RunKinds.Provision;
}

/// <summary>
/// What a run's context is, which decides how the engine approves and finishes it. Not <see cref="Data.Operations"/>: a retire
/// and an attach run are provision runs, and a rotation of a guest's key is a configure run.
/// </summary>
public static class RunKinds
{
    /// <summary>OpenTofu or the Proxmox API on the guest's machine: provision, retire and attach runs.</summary>
    public const string Provision = "provision";

    /// <summary>One Ansible action on the guest: configure and rotate-access runs.</summary>
    public const string Configure = "configure";

    /// <summary>A service's stages.</summary>
    public const string Pipeline = "pipeline";
}

/// <summary>
/// The workflow a run executes, as its reference resolved: <paramref name="Commit"/> is the commit of
/// <paramref name="Repository"/> its files come from, the release's, or for a workflow kept in the lab repository
/// (<paramref name="Repository"/> null) the lab repository's own commit. A run's bundle holds that commit's files.
/// </summary>
public sealed record WorkflowContext(string Id, string Version, string Reference, string Commit, string? Repository)
{
    public string Label => $"{Id}@{Version}";

    public static WorkflowContext Of(Definitions.WorkflowDefinition workflow, Definitions.WorkflowReference reference, string configCommit) =>
        new(workflow.Id, workflow.Version.ToString(), reference.ToString(), workflow.Commit ?? configCommit, workflow.Repository);

    /// <summary>The workflow as an approval document names it.</summary>
    public JsonObject Describe() => new()
    {
        ["id"] = Id,
        ["version"] = Version,
        ["reference"] = Reference,
        ["commit"] = Commit,
        ["repository"] = Repository,
    };
}

/// <summary>
/// See <see cref="RunContext.ComposeImages"/>. <paramref name="BaselineCommit"/> is the commit the <c>Before</c> side was
/// read at, null when nothing was applied before.
/// </summary>
public sealed record ComposeImagesContext(string? BaselineCommit, IReadOnlyList<ComposeImageChange> Images);

/// <summary>
/// See <see cref="RunContext.RepositoryChanges"/>: the ranges compared, and the guest's workflow, <paramref name="WorkflowId"/>, at the
/// version last applied and at the run's. <paramref name="FromVersion"/> is null when the applied revision does not say,
/// as for a workflow kept in the lab repository, or when it was another workflow.
/// </summary>
public sealed record RepositoryChangesContext(string WorkflowId, string? FromVersion, string ToVersion, IReadOnlyList<RepositoryRange> Ranges);

/// <summary>
/// Paths of one repository compared between two commits. <paramref name="Repository"/> is a workflows repository's URL, or
/// null for the lab repository. <paramref name="Group"/> is one of <see cref="RepositoryRangeGroups"/>.
/// </summary>
public sealed record RepositoryRange(string Group, string? Repository, string From, string To, IReadOnlyList<string> Paths);

public static class RepositoryRangeGroups
{
    /// <summary>The guest's own folder.</summary>
    public const string Guest = "guest";

    /// <summary>The workflow's folder and its setup stage's root.</summary>
    public const string Workflow = "workflow";
}

/// <summary>One compose service's image as written, at the commit last applied and at the run's; null where it had none.</summary>
public sealed record ComposeImageChange(string Service, string? Before, string? After);

/// <summary>One stage of a pipeline run, as it was built: exactly one of the two tools. <c>Workflow</c> is the workflow at its version.</summary>
public sealed record StageContext(string Name, string Workflow, OpenTofuContext? OpenTofu, AnsibleContext? Ansible);

/// <summary>
/// A rotation of a guest's own key. <see cref="Current"/> adds the candidate; the candidate does
/// everything after that; <see cref="Remove"/> are the versions it takes off the guest.
/// </summary>
public sealed record AccessRotationContext(int Current, int Candidate, IReadOnlyList<int> Remove);

/// <summary>An installation's snippet uploads: whose key opens which account, on which sshd.</summary>
public sealed record SnippetsContext(string Installation, string User, string Address, int Port);

public sealed record PolicyContext(string Approval, string ApprovalSetBy, string Destructive, string DestructiveSetBy, bool DestructiveExplicit = false);

/// <param name="TemplateImage">
/// For a guest whose template is built, the image its plan and apply fetch with <c>DownloadImage</c> before OpenTofu runs, as
/// <c>templateImage</c> in their input. See contracts/agent/v1/executors.md.
/// </param>
public sealed record OpenTofuContext(
    string Stack,
    string Root,
    string Image,
    JsonObject Variables,
    Dictionary<string, string> Env,
    Dictionary<string, string> SecretEnv,
    Definitions.TemplateImage? TemplateImage = null,
    int? TimeoutMinutes = null);

/// <summary>
/// A configure run: one action of a workflow's Ansible stage, against one guest. <c>Workflow</c> is the workflow at its version. <see cref="Vars"/> holds no secret
/// value; a secret var names its role in <see cref="RunContext.Secrets"/>.
/// </summary>
public sealed record AnsibleContext(
    string Workflow,
    string Action,
    string Root,
    string Playbook,
    string? Prepare,
    bool UsesAppliedSnapshot,
    bool Destructive,
    int? TimeoutMinutes,
    string Image,
    string GuestName,
    string GuestDirectory,
    string Address,
    int Port,
    string User,
    JsonObject Vars,
    IReadOnlyList<string> SecretVars,
    IReadOnlyList<string> SecretFiles,
    Dictionary<string, AnsibleOutcome> Outcomes,
    /// <summary>What changed under the workflow and its project since the guest's last successful run; null when it has none.</summary>
    IReadOnlyList<string>? ChangedFiles)
{
    /// <summary>
    /// The values its playbooks may report, by name, with the pattern each has to match whole: the workflow's <c>reports</c> when
    /// the run was made. Null in a run made before reports, or of a workflow that declares none.
    /// </summary>
    public IReadOnlyDictionary<string, string>? Reports { get; init; }

    /// <summary>
    /// What the guest's peers had reported when the run was made, as its playbooks get it in <c>octopushy.peers</c>: see
    /// <see cref="GuestReports.PeersAsync"/>. Fixed here so the approved document names exactly what the playbook gets. Null
    /// when the workflow names no peers.
    /// </summary>
    public JsonObject? Peers { get; init; }
}

/// <summary>
/// A verify attempt that was asked to read a container's host keys from the creation by run <paramref name="CreatedBy"/>.
/// <paramref name="Optional"/> when this run created nothing and retries an earlier creation's read.
/// </summary>
public sealed record HostKeysRequestContext(Guid AttemptId, Guid CreatedBy, bool Optional);

/// <summary>A declared outcome, as the run was built with it. Runs built before <paramref name="Promote"/> existed promote.</summary>
public sealed record AnsibleOutcome(string? Description, JsonObject? ApproveVars, string Result, bool Promote = true);

/// <param name="Kind">
/// How Proxmox lists the guest's machine, <c>qemu</c> or <c>lxc</c>, for the steps that check it or change its protection
/// through the API. Null in a run made before containers, which was a VM's.
/// </param>
public sealed record ProxmoxContext(
    string Endpoint,
    bool VerifyTls,
    string? CaCertificateKey,
    string? Node,
    int? Vmid,
    string? Name,
    string? ExpectIpv4,
    string? Kind = null)
{
    /// <summary>The machine's kind as the agent is told it: a run made before containers was a VM's.</summary>
    public string MachineKind => Kind ?? "qemu";

    /// <summary>The machine as messages name it: <c>VM</c> or <c>container</c>.</summary>
    public string Machine => MachineKind == "lxc" ? "container" : "VM";
}

/// <summary>Step names, shared with the API. <c>observe</c> is not a step: it names the work of an observation.</summary>
public static class StepNames
{
    public const string Plan = "plan";
    public const string Approval = "approval";
    public const string Unprotect = "unprotect";
    public const string Apply = "apply";
    /// <summary>Added to a provision run whose apply did not finish after it lifted the VM's protection.</summary>
    public const string Reprotect = "reprotect";
    /// <summary>An attach run's last step: turns on the protection of the machine a person attached.</summary>
    public const string Protect = "protect";
    public const string Verify = "verify";
    public const string VerifyAbsent = "verify-absent";
    public const string Observe = "observe";
    /// <summary>Shows what a configure run will do, with no secrets and no contact with the guest.</summary>
    public const string Preview = "preview";
    public const string Playbook = "playbook";
    /// <summary>A person decides what a playbook's declared outcome should lead to.</summary>
    public const string OutcomeApproval = "outcome-approval";
    /// <summary>The one further run a person may approve after a declared outcome.</summary>
    public const string PlaybookApproved = "playbook-approved";
    /// <summary>A fresh login with the key in use alone, so a rotation starts from a key shown to work.</summary>
    public const string VerifyCurrent = "verify-current";
    /// <summary>Adds a candidate key beside the keys on a guest, with the key in use.</summary>
    public const string AuthorizeKey = "authorize-key";
    /// <summary>A fresh login with the candidate alone, and the privileges a run needs.</summary>
    public const string VerifyKey = "verify-key";
    /// <summary>A person makes the candidate the key runs use, with that evidence in front of them.</summary>
    public const string PromoteKey = "promote-key";
    /// <summary>A separate decision to take the old key off the guest.</summary>
    public const string ApproveRemoval = "approve-removal";
    public const string RemoveKey = "remove-key";
    /// <summary>A fresh login with the promoted key, and proof the old one is gone.</summary>
    public const string VerifyRemoval = "verify-removal";
    /// <summary>A login with the old key, which sshd has to refuse. Only its answer shows the key is gone.</summary>
    public const string ConfirmRefused = "confirm-refused";

    /// <summary>The steps a person decides, whatever the policy says.</summary>
    public static bool IsAccessDecision(string name) => name is PromoteKey or ApproveRemoval;
}

/// <summary>The secret names executors look for.</summary>
public static class SecretNames
{
    public const string ProxmoxSharedToken = "proxmox.shared-token";
    public const string ProxmoxReadOnlyToken = "proxmox.read-only-token";
    public const string ProxmoxPrivilegedToken = "proxmox.privileged-token";
    /// <summary>Executor wire alias only; never a persisted role in new runs.</summary>
    public const string ProxmoxToken = "proxmox.token";
    public const string ProxmoxCa = "proxmox.ca";

    public const string AnsibleSshKey = "ansible.ssh-key";
    public const string AnsibleRefusedKeys = "ansible.refused-keys";
    public const string AnsibleHostKey = "ansible.host-key";

    /// <summary>A guest's private host key, for its provision run's plan only, which writes it into the guest's snippet.</summary>
    public const string GuestHostKey = "opentofu.host-key";
    /// <summary>The installation's snippet upload key, for provision applies only.</summary>
    public const string SnippetsKey = "snippets.ssh-key";
    /// <summary>The Proxmox host's own SSH host key, which the upload is pinned to. Public, like any pin.</summary>
    public const string SnippetsHostKey = "snippets.host-key";

    /// <summary>The environment the OpenTofu provider takes the upload login from, and the module the guest's private host key.</summary>
    public const string SnippetsKeyEnv = "PROXMOX_VE_SSH_PRIVATE_KEY";
    public const string SnippetsUserEnv = "PROXMOX_VE_SSH_USERNAME";
    public const string GuestHostKeyEnv = "TF_VAR_octopushy_host_key";

    /// <summary>
    /// A version of the guest's private host key that an OpenTofu step holds in its saved plan or state, given to the agent
    /// and the controller to mask and never mapped to the provider's environment. Not a binding of the run.
    /// </summary>
    public static string HostKeyMask(int version) => $"{HostKeyMaskPrefix}{version}";

    public const string HostKeyMaskPrefix = "mask.opentofu.host-key.v";

    /// <summary>The roles only a snippet upload binds.</summary>
    public static readonly IReadOnlyList<string> SnippetRoles = [GuestHostKey, SnippetsKey, SnippetsHostKey];

    /// <summary>A guest's <c>setup.secrets</c> entry.</summary>
    public static string AnsibleVar(string name) => $"ansible.var.{name}";

    /// <summary>A guest's <c>setup.secretFiles</c> entry.</summary>
    public static string AnsibleFile(string name) => $"ansible.file.{name}";
}
