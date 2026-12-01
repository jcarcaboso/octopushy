using Octopushy.Definitions;
using Octopushy.Server.Data;
using Octopushy.Server.Store;

namespace Octopushy.Server.Orchestration;

/// <summary>Builds pipeline runs.</summary>
public sealed partial class RunFactory
{
    /// <summary>
    /// A service's run: a plan or preview of every stage, one approval, then every stage applied in
    /// order. An Ansible stage runs its playbook on the guest's connection. An
    /// OpenTofu stage has its inputs and a state of its own, and no credentials of any kind.
    /// <paramref name="images"/> is kept in the context to be shown and nothing else; see <see cref="RunContext.ComposeImages"/>.
    /// </summary>
    public Run Pipeline(LabRepository repository, ServiceDefinition service, Resource resource, Resource guestResource, DefinitionRevision revision, string reason,
        ComposeImagesContext? images = null) =>
        BuildPipeline(repository, service, resource, guestResource, revision, reason, removalCommit: null, images);

    /// <summary>
    /// Removes a service whose folder was deleted: its removable stages in reverse order (OpenTofu destroy, and Ansible
    /// stages that declare a <c>remove</c> playbook), planned and previewed, approved once under its destructive policy,
    /// then applied in order. Built from <paramref name="lastDefined"/> so it undoes what that definition deployed.
    /// </summary>
    public Run RemoveService(LabRepository repository, ServiceDefinition service, Resource resource, Resource guestResource,
        DefinitionRevision lastDefined, string removalCommit, string reason) =>
        BuildPipeline(repository, service, resource, guestResource, lastDefined, reason, removalCommit, images: null);

    private Run BuildPipeline(LabRepository repository, ServiceDefinition service, Resource resource, Resource guestResource,
        DefinitionRevision revision, string reason, string? removalCommit, ComposeImagesContext? images)
    {
        var removal = removalCommit is not null;
        Managed(repository, repository.Guest(service.GuestAddress)?.InstallationAddress ?? string.Join('/', service.GuestAddress.Split('/').Take(2)));
        var inputs = PipelineInputs.Build(repository, service);
        var guest = inputs.Guest;
        if (guest.Retired)
            throw new RunException(removal ? "The service's guest is retired." : "A retired guest gets no new services.");
        var selected = removal ? inputs.Stages.Where(s => s.Definition.CanRemove).Reverse().ToList() : inputs.Stages.ToList();
        if (removal && selected.Count == 0)
            throw new RunException("This service's workflow declares no removal steps, so nothing can be removed automatically. Use Detach instead to forget it.");

        var secrets = new Dictionary<string, string>(StringComparer.Ordinal);
        var requestedVersions = new Dictionary<string, int>(StringComparer.Ordinal);
        var stages = new List<StageContext>();
        var workflow = inputs.Workflow.Label;
        foreach (var (stage, definition) in selected.Select(s => (s, s.Definition)))
        {
            void Bind(string role, StoreReference reference)
            {
                var scoped = RunContext.StageRole(stage.Name, role);
                secrets[scoped] = reference.Key;
                if (reference.Version is { } version)
                    requestedVersions[scoped] = version;
            }

            if (definition.Configure is not { } configure)
            {
                stages.Add(new StageContext(stage.Name, workflow, new OpenTofuContext(
                    $"{service.Address.Replace('/', '.')}.{stage.Name}",
                    definition.Root,
                    definition.Image ?? options.Value.Tools.OpenTofuImage,
                    stage.Inputs.DeepClone().AsObject(),
                    [],
                    [],
                    TimeoutMinutes: definition.TimeoutMinutes), null));
                continue;
            }

            if (ConfigureInputs.Reference(guest, "sshKey") is { } declared)
                Bind(SecretNames.AnsibleSshKey, declared);
            else
                secrets[RunContext.StageRole(stage.Name, SecretNames.AnsibleSshKey)] = GuestAccessCredentials.Key(guestResource.Id);
            // One trust source, chosen where every run that logs in chooses it: see BindHostKey.
            BindHostKey(repository, guest, guestResource.Id, pin => Bind(SecretNames.AnsibleHostKey, pin));
            foreach (var (name, reference) in stage.Secrets)
            {
                Bind(SecretNames.AnsibleVar(name), reference);
            }

            foreach (var (name, reference) in stage.SecretFiles)
            {
                Bind(SecretNames.AnsibleFile(name), reference);
            }

            var action = configure.OnChange!;
            stages.Add(new StageContext(stage.Name, workflow, null, new AnsibleContext(
                workflow,
                removal ? "remove" : action.Id,
                definition.Root,
                removal ? definition.RemovePlaybook! : action.Playbook,
                removal ? null : action.Prepare,
                removal ? false : action.UsesAppliedSnapshot,
                removal || action.Destructive,
                action.TimeoutMinutes,
                definition.Image ?? options.Value.Tools.AnsibleImage,
                guest.Id,
                service.Directory,
                ConfigureInputs.AddressOf(guest)!,
                guest.Json["access"]?["port"]?.GetValue<int>() ?? 22,
                guest.Json["access"]!["user"]!.GetValue<string>(),
                stage.Inputs.DeepClone().AsObject(),
                stage.Secrets.Keys.ToList(),
                stage.SecretFiles.Keys.ToList(),
                configure.Outcomes.ToDictionary(o => o.Key, o => new AnsibleOutcome(o.Value.Description, o.Value.ApproveVars, o.Value.Result, o.Value.Promote), StringComparer.Ordinal),
                null)));
        }

        var installation = repository.Installation(guest.InstallationAddress)!;
        var policy = PolicyResolver.For(repository, guest, service);
        var labels = PolicyResolver.AgentLabels(repository, guest, service);
        var run = NewRun(resource, removal ? Operations.Retire : Operations.Pipeline, revision, reason, new RunContext
        {
            Address = service.Address,
            Kind = RunKinds.Pipeline,
            Commit = revision.Commit,
            Workflow = WorkflowContext.Of(inputs.Workflow, service.WorkflowReference, revision.Commit),
            AgentLabels = labels.Value,
            AgentLabelsSetBy = labels.SetBy,
            Policy = new PolicyContext(policy.Approval.Value, policy.Approval.SetBy, policy.Destructive.Value, policy.Destructive.SetBy, policy.DestructiveExplicit),
            // No token goes with this. Trust in the installation still decides whether its guests are worked on.
            Proxmox = new ProxmoxContext(ProvisionInputs.EndpointFor(installation, installation.Hosts[guest.Host]), installation.Connection.VerifyTls, null,
                guest.Host, guest.Vmid, guest.Id, null),
            Secrets = secrets,
            RequestedSecretVersions = requestedVersions,
            DefinitionRemovedIn = removalCommit,
            Stages = stages,
            GuestResourceId = guestResource.Id,
            // A stage logs in to the guest its service is on, so it pins that guest's host key, Octopushy's when the guest names none.
            ManagedHostKey = stages.Any(s => s.Ansible is not null) && PinsManagedHostKey(repository, guest),
            ComposeImages = images,
        });
        run.InputsHash = removal ? RetireHash(inputs.Hash) : inputs.Hash;

        void Add(string name, string? stage, string kind) => run.Steps.Add(new Step
        {
            Id = Guid.CreateVersion7(),
            RunId = run.Id,
            Ordinal = run.Steps.Count,
            Name = name,
            Stage = stage,
            Kind = kind,
        });

        foreach (var stage in stages)
        {
            Add(stage.Ansible is null ? StepNames.Plan : StepNames.Preview, stage.Name, StepKinds.Agent);
        }

        Add(StepNames.Approval, null, StepKinds.Approval);
        foreach (var stage in stages)
        {
            Add(stage.Ansible is null ? StepNames.Apply : StepNames.Playbook, stage.Name, StepKinds.Agent);
        }

        return run;
    }
}
