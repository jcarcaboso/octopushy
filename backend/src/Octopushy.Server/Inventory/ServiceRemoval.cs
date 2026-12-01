using Microsoft.EntityFrameworkCore;
using Octopushy.Definitions;
using Octopushy.Server.Data;
using Octopushy.Server.Git;
using Octopushy.Server.Orchestration;

namespace Octopushy.Server.Inventory;

/// <summary>
/// Removal of a service whose folder was deleted. The removal run is built from the revision the
/// service was last applied from (or else last defined in), so it undoes what that definition
/// deployed, in reverse stage order, under that definition's approval and destructive policy.
/// </summary>
public static class ServiceRemoval
{
    public const string NoRemovalSteps = "The folder was deleted. Its workflow declares no removal steps, so nothing was removed and what it deployed is still on the guest. Restore the folder to keep managing it, or use Detach instead to forget it.";

    public const string GuestAlsoMissing = "The guest's folder was deleted too. Removing or detaching the guest removes this service.";

    /// <summary>Whether the service's last applied or defined revision declares at least one removable stage and its guest is still active.</summary>
    public static async Task<bool> CanRemoveAsync(OctopushyDb db, RevisionCache revisions, Resource resource, GuestConfiguration? state, CancellationToken ct)
    {
        if (resource.Kind != ResourceKinds.Service || resource.RetiredAt is not null)
            return false;
        var guest = await db.Resources.AsNoTracking()
            .FirstOrDefaultAsync(r => r.Address == resource.ParentAddress && r.Kind == ResourceKinds.Guest && r.RetiredAt == null, ct);
        if (guest is null || guest.MissingSince is not null)
            return false;
        try
        {
            var resolved = await LoadLastDefinedAsync(db, revisions, resource, state, ct);
            return resolved is not null && resolved.Value.Service.Stages.Any(s => s.Definition.CanRemove);
        }
        catch (Exception e) when (e is GitException or IOException or RunException)
        {
            return false;
        }
    }

    /// <summary>
    /// A removal run for <paramref name="resource"/>, deleted in <paramref name="removal"/>, or null when
    /// one is already under way, its workflow declares no removal steps, its guest is also missing, or (unless
    /// <paramref name="force"/>) it was already proposed for this occurrence.
    /// </summary>
    public static async Task<Run?> ProposeAsync(OctopushyDb db, RevisionCache revisions, RunFactory factory, Resource resource,
        DefinitionRevision removal, bool force, CancellationToken ct)
    {
        if (resource.Kind != ResourceKinds.Service || resource.RetiredAt is not null || resource.MissingSince is null)
            return null;
        if (await db.Runs.AnyAsync(r => r.ResourceId == resource.Id && r.Operation == Operations.Retire
            && r.Status != RunStatuses.Succeeded && r.Status != RunStatuses.Failed && r.Status != RunStatuses.Cancelled, ct))
            return null;

        var guest = await db.Resources.AsNoTracking()
            .FirstOrDefaultAsync(r => r.Address == resource.ParentAddress && r.Kind == ResourceKinds.Guest && r.RetiredAt == null, ct);
        if (guest is null || guest.MissingSince is not null)
        {
            if (force)
                throw new RunException("The service's guest is missing or retired; removing or detaching the guest removes this service.");
            resource.ProvisionWaiting = GuestAlsoMissing;
            return null;
        }

        var state = await db.GuestConfigurations.AsNoTracking().FirstOrDefaultAsync(c => c.ResourceId == resource.Id, ct);
        var resolved = await LoadLastDefinedAsync(db, revisions, resource, state, ct)
            ?? throw new RunException("No valid revision that defined this service is known; restore its folder or use Detach instead.");
        var (lastDefined, repository, service) = resolved;
        if (!service.Stages.Any(s => s.Definition.CanRemove))
        {
            if (force)
                throw new RunException("This service's workflow declares no removal steps, so nothing can be removed automatically. Use Detach instead to forget it.");
            resource.ProvisionWaiting = NoRemovalSteps;
            return null;
        }

        var run = factory.RemoveService(repository, service, resource, guest, lastDefined, removal.Commit,
            $"definition removed in {removal.Commit[..10]}");
        var sameWork = resource.DesiredInputsHash == run.InputsHash && resource.DesiredRevisionId == lastDefined.Id;
        if (!force && sameWork && await GuestRemoval.ProposedAsync(db, resource, run.InputsHash!, ct))
            return null;
        resource.ProvisionWaiting = null;
        GuestRemoval.Record(resource, run.InputsHash!, lastDefined.Id, run, sameWork);
        return run;
    }

    private static async Task<(DefinitionRevision Revision, LabRepository Repository, ServiceDefinition Service)?> LoadLastDefinedAsync(
        OctopushyDb db, RevisionCache revisions, Resource resource, GuestConfiguration? state, CancellationToken ct)
    {
        var eligible = RepositoryTrust.EligibleRevisions(db);
        var candidates = new List<DefinitionRevision>();
        if (state?.AppliedRevisionId is { } appliedId
            && await eligible.AsNoTracking().FirstOrDefaultAsync(r => r.Id == appliedId, ct) is { } applied)
            candidates.Add(applied);
        if (resource.LastRevisionId is { } lastId && candidates.All(c => c.Id != lastId)
            && await db.Revisions.AsNoTracking().FirstOrDefaultAsync(r => r.Id == lastId, ct) is { } last)
            candidates.Add(last);

        (DefinitionRevision Revision, LabRepository Repository, ServiceDefinition Service)? fallback = null;
        foreach (var candidate in candidates)
        {
            var repository = await revisions.GetAsync(candidate, ct);
            var service = repository.Service(resource.Address);
            if (service is null || !repository.IsValid(resource.Address))
                continue;
            if (service.Stages.Any(s => s.Definition.CanRemove))
                return (candidate, repository, service);
            fallback ??= (candidate, repository, service);
        }

        return fallback;
    }
}
