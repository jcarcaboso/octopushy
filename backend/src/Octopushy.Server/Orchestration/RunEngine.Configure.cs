using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Octopushy.Definitions;
using Octopushy.Server.Data;
using Octopushy.Server.Inventory;
using Octopushy.Server.Store;

namespace Octopushy.Server.Orchestration;

/// <summary>What is particular to a configure run: approval has no plan to read, and a playbook can report an outcome.</summary>
public sealed partial class RunEngine
{
    /// <summary>
    /// Applies the policy to a preview, or waits for a person on a declared outcome. Nothing shows
    /// what a playbook will change, so every run is treated as a change, and the workflow's
    /// declaration stands in for the plan's count of deletes.
    /// </summary>
    private async Task<bool> DecideConfigureApprovalAsync(OctopushyDb db, Run run, Step step, RunContext context, CancellationToken cancellationToken)
    {
        var preview = run.Steps.Single(s => s.Name == StepNames.Preview);
        var digest = preview.Outputs is null ? null : JsonNode.Parse(preview.Outputs)?["planSha256"]?.GetValue<string>();
        if (string.IsNullOrWhiteSpace(digest))
        {
            step.Status = StepStatuses.Failed;
            step.Detail = "The preview has no saved document for an approval to name.";
            Finish(run, RunStatuses.Failed, step.Detail);
            return false;
        }

        step.PlanSha256 = digest;
        var ansible = context.Ansible!;
        var policy = context.Policy!;
        step.StartedAt ??= clock.GetUtcNow();
        if (step.Name == StepNames.OutcomeApproval)
        {
            var reported = OutcomeOf(run);
            step.ApprovalRequired = true;
            step.Status = StepStatuses.AwaitingApproval;
            var vars = string.Join(", ", reported?.Declared.ApproveVars?.Select(p => p.Key) ?? []);
            var detail = $"The playbook reported {reported?.Name}"
                + (reported?.Detail is { } said ? $": {said}." : ".")
                + (reported?.Declared.Description is { } description ? $" {description}" : "")
                + $" Approving runs {ansible.Action} once more with {vars}.";
            step.Detail = reported is null ? detail : await ReportedAsync(db, reported.Source, detail, cancellationToken);
            return false;
        }

        if (StepNames.IsAccessDecision(step.Name))
        {
            step.ApprovalRequired = true;
            step.Status = StepStatuses.AwaitingApproval;
            step.Detail = step.Name == StepNames.PromoteKey
                ? "A fresh login with the candidate key alone worked, with the privileges a run needs. Promoting makes it the key runs use on this guest, and no other."
                : "Octopushy now uses the new key. Approving removes the old one from the guest. Other keys there are not touched.";
            return false;
        }

        var manual = policy.Approval == PolicyResolver.Manual;
        var destructiveManual = ansible.Destructive && policy.Destructive == PolicyResolver.Manual;
        step.ApprovalRequired = manual || destructiveManual;
        if (!step.ApprovalRequired)
        {
            step.Decision = StepDecisions.Approved;
            step.DecidedBy = StepDecisions.ByPolicy;
            step.DecidedAt = clock.GetUtcNow();
            step.DecisionNote = ansible.Destructive
                ? $"Approval and destructive are automatic (approval set by {policy.ApprovalSetBy}, destructive {policy.DestructiveSetBy})."
                : $"Approval is automatic (set by {policy.ApprovalSetBy}).";
            step.Status = StepStatuses.Succeeded;
            step.FinishedAt = clock.GetUtcNow();
            return true;
        }

        // An agent update a person asked for approves its guest's setup, whatever the approval policy; never a destructive one.
        if (!ansible.Destructive && step.Name == StepNames.Approval && await ApprovedByAgentUpdateAsync(db, run, step, cancellationToken))
            return true;

        step.Status = StepStatuses.AwaitingApproval;
        step.Detail = destructiveManual && !manual
            ? $"The workflow declares {ansible.Action} destructive and destructive is manual (set by {policy.DestructiveSetBy})."
            : $"Approval is manual (set by {policy.ApprovalSetBy}).";
        return false;
    }

    /// <summary>What the latest playbook step reported, if it was a declared outcome.</summary>
    internal static ReportedOutcome? OutcomeOf(Run run)
    {
        var context = RunContext.Parse(run.Context).Ansible!;
        var step = run.Steps.Where(s => s.Name is StepNames.Playbook or StepNames.PlaybookApproved && s.Outputs is not null)
            .MaxBy(s => s.Ordinal);
        var outputs = step?.Outputs is null ? null : JsonNode.Parse(step.Outputs);
        return outputs?["outcome"]?.GetValue<string>() is { } name && context.Outcomes.TryGetValue(name, out var declared)
            ? new ReportedOutcome(name, outputs["detail"]?.GetValue<string>(), declared, step!)
            : null;
    }

    /// <summary>What a playbook reported, and the step whose outputs say so.</summary>
    internal sealed record ReportedOutcome(string Name, string? Detail, AnsibleOutcome Declared, Step Source);

    /// <summary>Text built from what a step's attempt reported, masked whole: see <see cref="OutputDiagnostics"/>.</summary>
    private Task<string> ReportedAsync(OctopushyDb db, Step source, string text, CancellationToken cancellationToken) =>
        OutputDiagnostics.MaskAsync(db, masks, logs, source, text, cancellationToken);

    private async Task<string?> ConfiguredDetailAsync(OctopushyDb db, Run run, CancellationToken cancellationToken) =>
        OutcomeOf(run) is { } reported
            ? await ReportedAsync(db, reported.Source, $"The playbook reported {reported.Name}{(reported.Detail is { } detail ? $": {detail}" : "")}.", cancellationToken)
            : null;

    /// <summary>
    /// Whether a scheduled run has lost the right to start changing its guest. It has that right
    /// until its limit, counted from its time and not from when it was started: one starting
    /// hours late would run at a time nobody chose. What has gone out ends the usual way, and a
    /// person who is deciding, or has decided, overrides the limit: the time is then theirs.
    /// </summary>
    internal static bool MissedItsTime(Run run, DateTimeOffset now) =>
        run.Reason == RunReasons.Schedule
        && !RunStatuses.IsTerminal(run.Status)
        && run.Status != RunStatuses.Uncertain
        && (RunContext.Parse(run.Context).ScheduledFor ?? run.CreatedAt) + Planner.ScheduleLateLimit < now
        && !run.Steps.Any(s => s.Status == StepStatuses.AwaitingApproval || s is { ApprovalRequired: true, Decision: StepDecisions.Approved })
        && !run.Steps.SelectMany(s => s.Attempts).Any(a => a.Mutating && a.Status != AttemptStatuses.Queued);

    /// <summary>
    /// Cancels a scheduled run that has missed its time. Every release of a change comes through
    /// here, so nothing depends on how recently the periodic pass ran. A release passes the time
    /// it will record, read after the work that leads up to it, so that time is what gets decided.
    /// </summary>
    internal async Task<bool> StopIfLateAsync(OctopushyDb db, Run run, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (!MissedItsTime(run, now))
            return false;
        await CancelInternalAsync(db, run.Id, "This did not start within an hour of its time, so nothing reached the guest. The next time tries again.", cancellationToken);
        return true;
    }

    /// <summary>
    /// Settles a finished playbook. Success promotes what was prepared. A declared outcome waits
    /// for a person if the workflow lets one approve it, once, and otherwise ends as it declares:
    /// a declared success promotes like any other, unless it says <c>promote: false</c>, and a
    /// declared failure promotes nothing.
    /// A scheduled run never waits on an approvable one: holding the guest for a person would
    /// block every later run, so it ends as succeeded, promotes nothing, and the next time tries
    /// again. An outcome no person can approve has nothing to wait for, so it ends as declared
    /// on a scheduled run too.
    /// </summary>
    private async Task ApplyConfigureEffectsAsync(OctopushyDb db, Run run, Step step, CancellationToken cancellationToken)
    {
        var context = RunContext.Parse(run.Context).Ansible!;
        // Whatever the outcome: the playbook ended as it meant to, over this guest's pinned host key, so what it reported is
        // this guest's. Only the guest's own configure runs report; a rotation's playbooks are the server's.
        if (run.Operation == Operations.Configure && step.Outputs is { } stepOutputs
            && await db.GuestConfigurations.FirstOrDefaultAsync(c => c.ResourceId == run.ResourceId, cancellationToken) is { } reportsTo)
        {
            var parsedOutputs = JsonNode.Parse(stepOutputs);
            if (context.Reports is not null)
            {
                var refused = GuestReports.Record(reportsTo, context, parsedOutputs, run.Id, clock.GetUtcNow());
                if (refused.Count > 0)
                    step.Detail = $"Not kept, since the workflow does not declare it or it does not match its pattern: {string.Join(", ", refused)}.";
            }

            GuestDiskReport.Record(reportsTo, run, context.Action, parsedOutputs, clock.GetUtcNow());
        }

        var reported = OutcomeOf(run);
        var approvable = reported?.Declared.ApproveVars is not null;
        var scheduled = approvable && run.Reason == RunReasons.Schedule;
        var waits = approvable && step.Name == StepNames.Playbook && !scheduled;
        if (!waits)
        {
            foreach (var later in run.Steps.Where(s => s.Ordinal > step.Ordinal))
            {
                later.Status = StepStatuses.Skipped;
                later.Detail = reported is null ? "The playbook finished." : "The playbook reported an outcome that ends the run.";
            }
        }

        if (reported is not null)
        {
            if (scheduled)
            {
                step.Detail = await ReportedAsync(db, reported.Source,
                    $"It reported {reported.Name}. A scheduled run does not wait for a person, so the next time tries again.", cancellationToken);
                return;
            }

            var approvedOnce = approvable && step.Name == StepNames.PlaybookApproved;
            if (approvedOnce || !waits && reported.Declared.Result == "failed")
            {
                step.Status = StepStatuses.Failed;
                step.Detail = await ReportedAsync(db, reported.Source, $"It reported {reported.Name}{(reported.Detail is { } detail ? $": {detail}" : "")}"
                    + (approvedOnce ? ", after the one approved attempt." : "."), cancellationToken);
                return;
            }

            if (waits)
                return;
        }

        await RecordKeyUseAsync(db, run, step, cancellationToken);
        // Declared as changing nothing: what was applied before stays the last word, and a change still pending stays pending.
        if (reported is { Declared.Promote: false })
            return;
        var configuration = await db.GuestConfigurations.FirstOrDefaultAsync(c => c.ResourceId == run.ResourceId, cancellationToken);
        if (configuration is null)
            return;
        configuration.AppliedHash = run.InputsHash;
        configuration.AppliedRevisionId = run.RevisionId;
        configuration.AppliedAt = clock.GetUtcNow();
        configuration.AppliedAction = context.Action;
        var prepared = run.Steps.Single(s => s.Name == StepNames.Preview).Outputs is { } text ? JsonNode.Parse(text)?["prepared"] : null;
        if (prepared is JsonObject)
            configuration.Snapshot = prepared.ToJsonString();
    }

    // What each finished step of a rotation shows, one effect per step. A change is recorded when a login has shown it, not when it
    // was asked for.

    /// <summary>The run's rotation, and every access key of its guest, tracked: what a rotation's effects read and write.</summary>
    private static async Task<(AccessRotationContext Rotation, List<GuestAccessKey> Keys)> RotationKeysAsync(OctopushyDb db, Run run,
        CancellationToken cancellationToken)
    {
        var rotation = RunContext.Parse(run.Context).AccessRotation!;
        var keys = await db.GuestAccessKeys.Where(k => k.ResourceId == run.ResourceId).ToListAsync(cancellationToken);
        return (rotation, keys);
    }

    /// <summary><see cref="StepNames.AuthorizeKey"/>: the key in use added the candidate to the guest.</summary>
    private sealed class AuthorizeKeyEffect : IStepEffect
    {
        public async Task ApplyAsync(RunEngine engine, OctopushyDb db, VariableStore store, Run run, Step step, Resource resource, JsonNode? outputs,
            DateTimeOffset now, CancellationToken cancellationToken)
        {
            var (rotation, keys) = await RotationKeysAsync(db, run, cancellationToken);
            keys.Single(k => k.Version == rotation.Candidate).AuthorizedAt = now;
        }
    }

    /// <summary>
    /// <see cref="StepNames.VerifyCurrent"/> and <see cref="StepNames.VerifyKey"/>: a fresh login with one key alone, the key in use
    /// or the candidate, worked. A person's promotion of the candidate rests on what this records.
    /// </summary>
    private sealed class VerifyLoginEffect : IStepEffect
    {
        public async Task ApplyAsync(RunEngine engine, OctopushyDb db, VariableStore store, Run run, Step step, Resource resource, JsonNode? outputs,
            DateTimeOffset now, CancellationToken cancellationToken)
        {
            var (rotation, keys) = await RotationKeysAsync(db, run, cancellationToken);
            var verified = keys.Single(k => k.Version == (step.Name == StepNames.VerifyKey ? rotation.Candidate : rotation.Current));
            verified.VerifiedAt = now;
            verified.VerifiedRunId = run.Id;
        }
    }

    /// <summary><see cref="StepNames.ConfirmRefused"/>: the old keys are removed, and their versions revoked, once sshd refused every one.</summary>
    private sealed class ConfirmRefusedEffect : IStepEffect
    {
        public async Task ApplyAsync(RunEngine engine, OctopushyDb db, VariableStore store, Run run, Step step, Resource resource, JsonNode? outputs,
            DateTimeOffset now, CancellationToken cancellationToken)
        {
            var (rotation, keys) = await RotationKeysAsync(db, run, cancellationToken);
            // Only sshd refusing them counts. Until then they stay on the list, so a later
            // rotation looks again, and takes off whatever is still there.
            if (outputs?["refusedKeys"]?.GetValue<int>() != rotation.Remove.Count)
            {
                step.Status = StepStatuses.Failed;
                step.Detail = "Nothing showed sshd refusing every old key.";
                if (step.Attempts.MaxBy(a => a.Number) is { } attempt)
                {
                    attempt.Status = AttemptStatuses.Failed;
                    attempt.Error = step.Detail;
                }

                return;
            }

            foreach (var removed in keys.Where(k => rotation.Remove.Contains(k.Version)))
            {
                removed.RemovedAt = now;
            }

            await GuestAccessCredentials.RevokeRemovedAsync(db, run.ResourceId, rotation, now, cancellationToken);
        }
    }

    /// <summary>A person's decision, on the record with what it rested on.</summary>
    private async Task PromoteRotatedKeyAsync(OctopushyDb db, Guid runId, string user, string? note, CancellationToken cancellationToken)
    {
        var run = await LoadRunAsync(db, runId, cancellationToken);
        var verification = run.Steps.Single(s => s.Name == StepNames.VerifyKey).Attempts.MaxBy(a => a.Number)!;
        var evidence = $"Run #{run.Number}, attempt {verification.Id}: a fresh login with this key alone, finished {verification.FinishedAt:u}."
            + (string.IsNullOrWhiteSpace(note) ? "" : $" {note.Trim()}");
        await GuestAccessCredentials.PromoteAsync(db, run.ResourceId, RunContext.Parse(run.Context).AccessRotation!, user, evidence, clock.GetUtcNow(), cancellationToken);
    }

    /// <summary>An apply carrying Octopushy's key finished. Whether it reached the machine is for a login to show.</summary>
    private static async Task RecordProvisionedKeyAsync(OctopushyDb db, Run run, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var context = RunContext.Parse(run.Context);
        if (!context.ManagedAccess)
            return;
        // A container takes its keys only when it is created: its module ignores them afterwards, since the provider would
        // replace it for them. So only an apply that made this guest's container carried the key to it.
        if (context.Proxmox.MachineKind == "lxc"
            && (run.Steps.SingleOrDefault(s => s.Name == StepNames.Plan)?.Outputs is not { } plan
                || !GuestVmPlan.MakesGuestMachine(JsonNode.Parse(plan), context)))
            return;
        var key = await db.GuestAccessKeys.FirstOrDefaultAsync(k => k.ResourceId == run.ResourceId && k.Bootstrap, cancellationToken);
        if (key is not null)
            key.ProvisionedAt = now;
    }

    /// <summary>A run holding this key finished having done something. That is use, not proof of a login.</summary>
    private async Task RecordKeyUseAsync(OctopushyDb db, Run run, Step step, CancellationToken cancellationToken)
    {
        var context = RunContext.Parse(run.Context).ForStep(step);
        var guest = context.GuestResourceId ?? run.ResourceId;
        if (context.Secrets.GetValueOrDefault(SecretNames.AnsibleSshKey) != GuestAccessCredentials.Key(guest)
            || !context.SecretVersions.TryGetValue(SecretNames.AnsibleSshKey, out var version))
            return;
        var recap = step.Outputs is { } outputs ? JsonNode.Parse(outputs)?["recap"] : null;
        if ((recap?["ok"]?.GetValue<int>() ?? 0) + (recap?["changed"]?.GetValue<int>() ?? 0) == 0)
            return;
        var key = await db.GuestAccessKeys.FirstOrDefaultAsync(k => k.ResourceId == guest && k.Version == version, cancellationToken);
        if (key is not null)
        {
            key.LastUsedAt = clock.GetUtcNow();
            key.LastUsedRunId = run.Id;
        }
    }

    /// <summary>A provision run that created or replaced something may have made a new machine, which has to be configured.</summary>
    private static async Task ProposeConfigurationAgainAsync(OctopushyDb db, Run run, CancellationToken cancellationToken)
    {
        var counts = run.Steps.Single(s => s.Name == StepNames.Plan).Outputs is { } text ? JsonNode.Parse(text)?["counts"] : null;
        if ((counts?["create"]?.GetValue<int>() ?? 0) + (counts?["replace"]?.GetValue<int>() ?? 0) == 0)
            return;
        var configuration = await db.GuestConfigurations.FirstOrDefaultAsync(c => c.ResourceId == run.ResourceId, cancellationToken);
        if (configuration is not null)
        {
            configuration.ProposedHash = null;
            // What it reported was of a machine that may be gone: its peers get nothing of it until its setup reports again.
            configuration.Reports = null;
            configuration.DiskReport = null;
        }
    }
}
