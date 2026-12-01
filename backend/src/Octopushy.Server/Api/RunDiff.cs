using System.Text;
using Octopushy.Server.Git;
using Octopushy.Server.Orchestration;

namespace Octopushy.Server.Api;

/// <summary>
/// A configure run's repository diff: the text of the ranges its context recorded, read from the mirrors now. Local reads, and
/// one limit of files and bytes across every range.
/// </summary>
public static class RunDiff
{
    public static async Task<RunDiffDto> BuildAsync(RepositoryChangesContext? changes, RepositoryMirror lab, WorkflowsMirrors workflows,
        CancellationToken cancellationToken)
    {
        if (changes is null)
            return new RunDiffDto([]);
        var groups = new List<RunDiffGroupDto>();
        var files = RepositoryMirror.DiffFileLimit;
        var bytes = RepositoryMirror.DiffByteLimit;
        foreach (var range in changes.Ranges)
        {
            var mirror = range.Repository is { } url ? workflows.For(url) : lab;
            // Past the limit of files, a range still says how many it has.
            var diff = await mirror.DiffAsync(range.From, range.To, range.Paths, cancellationToken, Math.Max(files, 0), Math.Max(bytes, 0));
            files -= diff.Files.Count;
            bytes -= diff.Files.Sum(f => f.Patch is null ? 0 : Encoding.UTF8.GetByteCount(f.Patch));
            var workflow = range.Group == RepositoryRangeGroups.Workflow;
            groups.Add(new RunDiffGroupDto(
                range.Group,
                workflow ? changes.WorkflowId : range.Paths[0],
                range.Repository,
                range.From,
                range.To,
                workflow ? changes.FromVersion : null,
                workflow ? changes.ToVersion : null,
                range.Paths,
                diff.Files.Select(f => new RunDiffFileDto(f.Path, f.Status, f.Additions, f.Deletions, f.Binary, f.Truncated, f.Patch)).ToList(),
                diff.Omitted));
        }

        return new RunDiffDto(groups);
    }
}
