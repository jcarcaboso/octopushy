using System.Security.Cryptography;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Octopushy.Definitions;
using Octopushy.Server.Agents;
using Octopushy.Server.Changes;
using Octopushy.Server.Data;
using Octopushy.Server.Git;
using Octopushy.Server.Icons;
using Octopushy.Server.Inventory;
using Octopushy.Server.Options;
using Octopushy.Server.Orchestration;
using Octopushy.Server.Store;
using Octopushy.Server.Uptime;

namespace Octopushy.Server.Api;

public static partial class Endpoints
{
    public static void MapApi(this IEndpointRouteBuilder app)
    {
        var api = app.MapGroup("/api")
            .RequireAuthorization()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status409Conflict);
        MapOverview(api);
        MapRepository(api.MapGroup("/repository").WithTags("Repository"));
        MapInventory(api);
        api.MapIcons();
        api.MapTofuState();
        MapRuns(api);
        MapAgents(api.MapGroup("/agents").WithTags("Agents"));
        api.MapRepositoryEditor();
        api.MapChanges();
        api.MapDeploy();
        MapVariables(api.MapGroup("/variables").WithTags("Variables"));
        Notifications.NotificationHub.MapNotifications(api);
        Notifications.WebhookEndpoints.MapWebhook(api);
    }

    private static void MapOverview(RouteGroupBuilder api)
    {
        api.MapGet("/overview", async (Views views, OctopushyDb db, CancellationToken ct) =>
            TypedResults.Ok(await views.OverviewAsync(await RepositoryAsync(db, views, ct, workflows: false), ct)))
            .WithTags("Overview")
            .WithName("getOverview");
    }

    private static void MapRepository(RouteGroupBuilder group)
    {
        group.MapGet("", async (OctopushyDb db, Views views, RepositorySync sync, CancellationToken ct) => TypedResults.Ok(await RepositoryAsync(db, views, ct, sync: sync)))
            .WithName("getRepository");

        group.MapPut("", async Task<Results<Ok<RepositoryDto>, ProblemHttpResult>> (
            RepositoryUpdate update, RunEngine engine, RepositorySync sync, TimeProvider clock, CancellationToken ct) =>
        {
            if (update.CredentialKind is not ("none" or "token" or "ssh"))
            {
                return TypedResults.Problem(title: "The credential kind is none, token, or ssh.", statusCode: 400);
            }

            if (update.PollSeconds is < 10 or > 86400)
            {
                return TypedResults.Problem(title: "Poll between every 10 seconds and once a day.", statusCode: 400);
            }

            return await engine.ExecuteAsync(async (db, services) =>
            {
                var store = services.GetRequiredService<VariableStore>();
                var views = services.GetRequiredService<Views>();
                var settings = await db.RepositorySettings.Where(r => r.Id == 1).FirstOrDefaultAsync(ct);
                if (settings is null)
                {
                    settings = new RepositorySettings();
                    db.RepositorySettings.Add(settings);
                }

                var url = string.IsNullOrWhiteSpace(update.Url) ? null : update.Url.Trim();
                if (settings.Url != url || settings.Branch != update.Branch.Trim())
                {
                    settings.SourceId = Guid.NewGuid();
                    settings.HeadCommit = null;
                    settings.HeadRevisionId = null;
                    settings.LastFetchAt = null;
                    settings.LastFetchError = null;
                    settings.WorkflowsRepository = null;
                    settings.ConfirmedWorkflowsRepository = null;
                    settings.ConfirmedWorkflowsCredentialKey = null;
                    settings.ConfirmedWorkflowsCredentialVersion = null;
                    settings.WorkflowsConfirmedAt = null;
                    settings.WorkflowsConfirmedBy = null;
                    WorkflowSourceTrust.ClearPending(settings);
                    settings.WorkflowsLastFetchAt = null;
                    settings.WorkflowsLastFetchError = null;
                }

                settings.Url = url;
                settings.Branch = update.Branch.Trim();
                settings.PollSeconds = update.PollSeconds;
                settings.CredentialKind = update.CredentialKind;
                settings.CredentialUsername = string.IsNullOrWhiteSpace(update.CredentialUsername) ? null : update.CredentialUsername.Trim();
                settings.UpdatedAt = clock.GetUtcNow();
                await db.SaveChangesAsync(ct);
                if (!string.IsNullOrEmpty(update.CredentialSecret))
                {
                    await store.SetInternalAsync(RepositorySync.CredentialKey, update.CredentialSecret, Visibilities.Secret, "Credential for reading the lab repository.", ct);
                }

                sync.Trigger();
                return TypedResults.Ok(await RepositoryAsync(db, views, ct, sync: sync));
            }, ct);
        })
        .WithName("updateRepository");

        // Only an interactive operator session may grant trust; automation tokens may not grant it.
        group.MapPost("/workflows/trust", async Task<Results<Ok<RepositoryDto>, ProblemHttpResult>> (
            ConfirmWorkflowSourceRequest request, HttpContext http, RunEngine engine, RepositorySync sync,
            IOptions<OctopushyOptions> options, TimeProvider clock, CancellationToken ct) =>
        {
            return await engine.ExecuteAsync<Results<Ok<RepositoryDto>, ProblemHttpResult>>(async (db, services) =>
            {
                var settings = await db.RepositorySettings.SingleOrDefaultAsync(s => s.Id == 1, ct);
                var proposed = new WorkflowsSetting(request.Repository,
                    request.CredentialKey is { } key ? new StoreReference(key, request.CredentialVersion) : null);
                if (request.CredentialVersion != proposed.Credential?.Version
                    || settings is null || settings.Url is null || settings.SourceId != request.SourceId
                    || settings.PendingWorkflowsRepository is null || settings.PendingWorkflowsCommit is null
                    || settings.PendingWorkflowsCommit != request.Commit || WorkflowSourceTrust.Pending(settings) != proposed)
                    return TypedResults.Problem(statusCode: 409, title: "The proposed workflows source changed. Sync and review it again.");
                if (WorkflowSourceTrust.Rejection(proposed, options.Value.AllowLocalWorkflowSources) is { } rejection)
                    return TypedResults.Problem(statusCode: 400, title: rejection);
                settings.ConfirmedWorkflowsRepository = proposed.Repository;
                settings.ConfirmedWorkflowsCredentialKey = proposed.Credential?.Key;
                settings.ConfirmedWorkflowsCredentialVersion = proposed.Credential?.Version;
                settings.WorkflowsConfirmedAt = clock.GetUtcNow();
                settings.WorkflowsConfirmedBy = http.User.Identity?.Name ?? "operator";
                WorkflowSourceTrust.ClearPending(settings);
                settings.WorkflowsLastFetchAt = null;
                settings.WorkflowsLastFetchError = null;
                await db.SaveChangesAsync(ct);
                sync.Trigger();
                return TypedResults.Ok(await RepositoryAsync(db, services.GetRequiredService<Views>(), ct, sync: sync));
            }, ct);
        })
        .RequireAuthorization(new AuthorizationPolicyBuilder(CookieAuthenticationDefaults.AuthenticationScheme).RequireAuthenticatedUser().Build())
        .WithName("trustWorkflowSource");

        group.MapPost("/sync", (RepositorySync sync) =>
        {
            sync.Trigger();
            return TypedResults.Accepted((string?)null);
        })
        .WithName("syncRepository");

        group.MapGet("/revisions", async (OctopushyDb db, int? limit, CancellationToken ct) =>
        {
            var settings = await db.RepositorySettings.AsNoTracking().SingleOrDefaultAsync(s => s.Id == 1, ct);
            return TypedResults.Ok((await db.Revisions.AsNoTracking().OrderByDescending(r => r.Sequence).Take(Math.Clamp(limit ?? 30, 1, 200)).ToListAsync(ct))
                .Select(r => Views.Revision(r, RepositoryTrust.IsCurrentSource(r, settings))).ToList());
        })
        .WithName("listRevisions");

        group.MapGet("/revisions/{id:guid}", async Task<Results<Ok<RevisionDetailDto>, NotFound>> (Guid id, OctopushyDb db, CancellationToken ct) =>
        {
            var revision = await db.Revisions.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, ct);
            if (revision is null) return TypedResults.NotFound();
            var settings = await db.RepositorySettings.AsNoTracking().SingleOrDefaultAsync(s => s.Id == 1, ct);
            return TypedResults.Ok(new RevisionDetailDto(Views.Revision(revision, RepositoryTrust.IsCurrentSource(revision, settings)), Views.Issues(revision.Issues)));
        })
        .WithName("getRevision");
    }

    private static void MapInventory(RouteGroupBuilder api)
    {
        api.MapGet("/inventory", async (Views views, CancellationToken ct) => TypedResults.Ok(await views.InventoryAsync(ct)))
            .WithTags("Inventory")
            .WithName("getInventory");

        api.MapGet("/uptime", async (OctopushyDb db, UptimeMonitor monitor, TimeProvider clock, CancellationToken ct) =>
                TypedResults.Ok(await UptimeReport.BuildAsync(db, monitor, clock.GetUtcNow(), ct)))
            .WithTags("Inventory")
            .WithName("getUptime");

        api.MapGet("/guests/{id:guid}", async Task<Results<Ok<GuestDetailDto>, NotFound>> (Guid id, Views views, CancellationToken ct) =>
            await views.GuestAsync(id, ct) is { } guest ? TypedResults.Ok(guest) : TypedResults.NotFound())
            .WithTags("Inventory")
            .WithName("getGuest");

        api.MapPost("/guests/{id:guid}/plan", async (Guid id, Planner planner, CancellationToken ct) =>
            TypedResults.Ok(new StartedRun(await planner.PlanGuestAsync(id, ct))))
            .WithTags("Inventory")
            .WithName("planGuest");

        api.MapPost("/guests/{id:guid}/attach", async (Guid id, Planner planner, HttpContext http, CancellationToken ct) =>
            TypedResults.Ok(new StartedRun(await planner.AttachGuestAsync(id, http.User.Identity!.Name!, ct))))
            .WithTags("Inventory")
            .WithName("attachGuest");

        api.MapPost("/guests/{id:guid}/detach", async Task<NoContent> (Guid id, DetachGuestRequest request, RunEngine engine, HttpContext http, CancellationToken ct) =>
        {
            await engine.DetachGuestAsync(id, request.Address, http.User.Identity!.Name!, ct);
            return TypedResults.NoContent();
        })
            .WithTags("Inventory")
            .WithName("detachGuest");

        api.MapPost("/guests/{id:guid}/configure", async (Guid id, ConfigureGuestRequest request, Planner planner, CancellationToken ct) =>
            TypedResults.Ok(new StartedRun(await planner.ConfigureGuestAsync(id, request.Action, ct))))
            .WithTags("Inventory")
            .WithName("configureGuest");

        api.MapGet("/services/{id:guid}", async Task<Results<Ok<ServiceDetailDto>, NotFound>> (Guid id, Views views, CancellationToken ct) =>
            await views.ServiceAsync(id, ct) is { } service ? TypedResults.Ok(service) : TypedResults.NotFound())
            .WithTags("Inventory")
            .WithName("getService");

        api.MapPost("/services/{id:guid}/deploy", async (Guid id, Planner planner, CancellationToken ct) =>
            TypedResults.Ok(new StartedRun(await planner.DeployServiceAsync(id, ct))))
            .WithTags("Inventory")
            .WithName("deployService");

        api.MapPost("/services/{id:guid}/remove", async (Guid id, Planner planner, CancellationToken ct) =>
            TypedResults.Ok(new StartedRun(await planner.RemoveServiceAsync(id, ct))))
            .WithTags("Inventory")
            .WithName("removeService");

        api.MapPost("/services/{id:guid}/detach", async Task<NoContent> (Guid id, DetachServiceRequest request, RunEngine engine, HttpContext http, CancellationToken ct) =>
        {
            await engine.DetachServiceAsync(id, request.Address, http.User.Identity!.Name!, ct);
            return TypedResults.NoContent();
        })
            .WithTags("Inventory")
            .WithName("detachService");

        api.MapPost("/guests/{id:guid}/access/rotate", async (Guid id, Planner planner, CancellationToken ct) =>
            TypedResults.Ok(new StartedRun(await planner.RotateAccessAsync(id, ct))))
            .WithTags("Inventory")
            .WithName("rotateGuestAccess");

        api.MapGet("/templates", async (Views views, CancellationToken ct) => TypedResults.Ok(await views.TemplatesAsync(ct)))
            .WithTags("Inventory")
            .WithName("listTemplates");

        // Builds a built template's current key again: after a failure, which is not retried by itself, or a deletion.
        api.MapPost("/templates/{id}/build", async (string id, RunEngine engine, Views views, CancellationToken ct) =>
        {
            await engine.RetryImageBuildAsync(id, ct);
            return TypedResults.Ok((await views.TemplatesAsync(ct)).FirstOrDefault(t => t.Id == id));
        })
            .WithTags("Inventory")
            .WithName("buildTemplate");

        api.MapGet("/installations/{id:guid}", async Task<Results<Ok<InstallationDetailDto>, NotFound>> (Guid id, Views views, CancellationToken ct) =>
            await views.InstallationAsync(id, ct) is { } installation ? TypedResults.Ok(installation) : TypedResults.NotFound())
            .WithTags("Inventory")
            .WithName("getInstallation");

        api.MapDelete("/installations/{id:guid}", async Task<Results<NoContent, NotFound>> (
            Guid id, string address, RunEngine engine, CancellationToken ct) =>
            await engine.DeleteInstallationAsync(id, address, ct) ? TypedResults.NoContent() : TypedResults.NotFound())
            .WithTags("Inventory")
            .WithName("deleteInstallation");

        // The key snippet uploads use, made when a person asks for it, since they install its public half on each host.
        // Asking again returns the same key: replacing it is not done here.
        api.MapPost("/installations/{id:guid}/snippets-key", async (Guid id, RunEngine engine, TimeProvider clock, CancellationToken ct) =>
            TypedResults.Ok(await engine.ExecuteAsync(async (db, services) =>
            {
                var resource = await db.Resources.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id && r.Kind == ResourceKinds.Installation && r.RetiredAt == null, ct)
                    ?? throw new RunException("There is no such installation.");
                await InstallationSnippetCredentials.EnsureAsync(db, services.GetRequiredService<VariableStore>(), resource.Address, clock.GetUtcNow(), ct);
                return await services.GetRequiredService<Views>().SnippetAccessAsync(
                    resource.Address, resource.Definition is null ? null : JsonNode.Parse(resource.Definition), ct);
            }, ct)))
            .WithTags("Inventory")
            .WithName("createInstallationSnippetsKey");

        api.MapPost("/installations/{id:guid}/observe", async (Guid id, Planner planner, CancellationToken ct) =>
        {
            await planner.ObserveAsync(id, ct);
            return TypedResults.NoContent();
        })
            .WithTags("Inventory")
            .WithName("observeInstallation");

        // Sends a Wake-on-LAN packet for one of the installation's hosts, through every connected agent that can.
        api.MapPost("/installations/{id:guid}/hosts/{host}/wake", async (Guid id, string host, HttpContext http, OctopushyDb db,
            AgentConnections connections, ILoggerFactory loggers, CancellationToken ct) =>
        {
            var agents = await HostWake.WakeAsync(db, connections, id, host, ct);
            loggers.CreateLogger(typeof(HostWake)).LogInformation("{Actor} requested Wake-on-LAN for the host {Host} of installation {Installation}; queued for {Agents} agent(s)",
                http.User.Identity?.Name, host, id, agents);
            return TypedResults.Ok(new WakeHostDto(agents));
        })
            .WithTags("Inventory")
            .WithName("wakeInstallationHost");

        api.MapPost("/installations/{id:guid}/trust", async (Guid id, TrustInstallationRequest request, HttpContext http,
            RunEngine engine, OrchestratorSignal signal, TimeProvider clock, CancellationToken ct) =>
            TypedResults.Ok(await engine.ExecuteAsync(async (db, _) =>
            {
                var resource = await db.Resources.FirstOrDefaultAsync(r => r.Id == id && r.Kind == ResourceKinds.Installation && r.RetiredAt == null, ct)
                    ?? throw new RunException("There is no such installation.");
                if (!resource.Valid || resource.MissingSince is not null || resource.Definition is null)
                    throw new RunException("Fix the installation's definition before trusting it.");
                var actor = http.User.Identity?.Name;
                if (string.IsNullOrWhiteSpace(actor)) throw new RunException("An authenticated operator is required.");
                // Trust exactly the endpoints the operator saw: a newer definition may point elsewhere.
                var endpoints = RepositoryTrust.DeclaredEndpoints(JsonNode.Parse(resource.Definition));
                if (endpoints.Count == 0 || !endpoints.SequenceEqual(request.Endpoints.Distinct().Order(StringComparer.Ordinal), StringComparer.Ordinal))
                    throw new RunException("The installation's endpoints changed since they were shown. Review them again.");
                var trust = await db.InstallationTrusts.FirstOrDefaultAsync(t => t.Address == resource.Address, ct);
                if (trust is null)
                {
                    trust = new InstallationTrust { Address = resource.Address, TrustedBy = actor };
                    db.InstallationTrusts.Add(trust);
                }
                trust.Endpoints = endpoints;
                trust.TrustedAt = clock.GetUtcNow();
                trust.TrustedBy = actor;
                // Trust while observed only covers observations alone. Trust as managed ends what it still reserved.
                trust.ObservedOnly = resource.ObservedOnly;
                if (!resource.ObservedOnly)
                {
                    resource.ObservedOnlyStoreKeys = [];
                    resource.ObservedOnlyEndpoints = [];
                }
                foreach (var run in await db.Runs.Where(r => r.Status == RunStatuses.Blocked && r.BlockReason == RunBlockReasons.InstallationTrust).ToListAsync(ct))
                {
                    if (RepositoryTrust.InstallationAddress(RunContext.Parse(run.Context).Address) != resource.Address) continue;
                    run.Status = run.StartedAt is null ? RunStatuses.Queued : RunStatuses.Running;
                    run.Detail = null;
                    run.BlockReason = null;
                }
                await db.SaveChangesAsync(ct);
                signal.Wake();
                return Views.Trust(resource, trust);
            }, ct)))
            .WithTags("Inventory")
            .WithName("trustInstallation");
    }

    private static void MapRuns(RouteGroupBuilder api)
    {
        var group = api.MapGroup("/runs").WithTags("Runs");

        group.MapGet("", async (OctopushyDb db, Guid? resourceId, string? status, int? limit, CancellationToken ct) =>
        {
            var query = db.Runs.AsNoTracking();
            if (resourceId is { } resource)
            {
                query = query.Where(r => r.ResourceId == resource);
            }

            if (!string.IsNullOrEmpty(status))
            {
                query = query.Where(r => r.Status == status);
            }

            var runs = await Views.ForSummary(query.OrderByDescending(r => r.CreatedAt).Take(Math.Clamp(limit ?? 50, 1, 500))).ToListAsync(ct);
            var ids = runs.Select(r => r.ResourceId).Distinct().ToList();
            var resources = await db.Resources.AsNoTracking().Where(r => ids.Contains(r.Id)).Select(r => new { r.Id, r.Address, r.Kind })
                .ToDictionaryAsync(r => r.Id, r => (r.Address, r.Kind), ct);
            return TypedResults.Ok(runs.Select(r => Views.Summary(r, resources.GetValueOrDefault(r.ResourceId, ("?", "?")))).ToList());
        })
        .WithName("listRuns");

        group.MapGet("/{id:guid}", async Task<Results<Ok<RunDetailDto>, NotFound>> (Guid id, OctopushyDb db, AttemptLogStore logs, CancellationToken ct) =>
        {
            var run = await db.Runs.AsNoTracking().Include(r => r.Steps).ThenInclude(s => s.Attempts).AsSplitQuery()
                .FirstOrDefaultAsync(r => r.Id == id, ct);
            if (run is null)
            {
                return TypedResults.NotFound();
            }

            var resource = await db.Resources.AsNoTracking().Where(r => r.Id == run.ResourceId).Select(r => new { r.Address, r.Kind }).FirstOrDefaultAsync(ct);
            var agentIds = run.Steps.SelectMany(s => s.Attempts).Select(a => a.AgentId).OfType<Guid>().Distinct().ToList();
            var agents = await db.Agents.AsNoTracking().Where(a => agentIds.Contains(a.Id)).ToDictionaryAsync(a => a.Id, a => a.Name, ct);
            var context = RunContext.Parse(run.Context);
            var access = new Dictionary<Guid, string?>();
            foreach (var step in run.Steps)
                access[step.Id] = await NetworkRequirements.CoverageAsync(db, step, context, ct);
            // Counted by the log store, which keeps each log's count as it writes it: live while the attempt runs.
            var logLines = new Dictionary<Guid, long>();
            foreach (var attempt in run.Steps.SelectMany(s => s.Attempts))
                logLines[attempt.Id] = await logs.LineCountAsync(attempt.Id, ct);
            var steps = run.Steps.OrderBy(s => s.Ordinal).Select(s => new StepDto(
                s.Id,
                s.Ordinal,
                s.Name,
                s.Kind,
                s.Status,
                s.Detail,
                s.StartedAt,
                s.FinishedAt,
                s.Outputs is null ? null : JsonNode.Parse(s.Outputs),
                Views.Plan(s),
                s.Kind == StepKinds.Approval
                    ? new ApprovalDto(s.ApprovalRequired, s.Decision, s.DecidedBy, s.DecidedAt, s.DecisionNote, s.PlanSha256,
                        s.Document is null ? null : JsonNode.Parse(s.Document))
                    : null,
                s.Attempts.OrderBy(a => a.Number).Select(a => new AttemptDto(
                    a.Id, a.Number, a.Executor, a.Action, a.Status, a.WaitingReason, a.AgentId,
                    a.AgentId is { } agent ? agents.GetValueOrDefault(agent) : null,
                    a.CreatedAt, a.AssignedAt, a.StartedAt, a.FinishedAt, a.Error, a.LateResult, logLines[a.Id], a.Mutating)).ToList(),
                Views.ConfigurePreview(s, context.PreviousPrepared),
                s.Stage,
                access[s.Id]))
                .ToList();
            return TypedResults.Ok(new RunDetailDto(
                Views.Summary(run, resource?.Address ?? "?", resource?.Kind ?? "?"),
                steps,
                context.AgentLabels,
                context.AgentLabelsSetBy,
                context.Policy is { } p ? new RunPolicyDto(p.Approval, p.ApprovalSetBy, p.Destructive, p.DestructiveSetBy) : null,
                Views.CanCancel(run),
                run.Status == RunStatuses.Uncertain,
                context.Workflow is { } w ? new RunWorkflowDto(w.Id, w.Version, w.Reference, w.Commit, w.Repository) : null,
                await Planner.CanRunAgainAsync(db, run, ct),
                !RunStatuses.IsTerminal(run.Status) && Views.Applying(run),
                context.ComposeImages?.Images.Select(i => new RunImageDto(i.Service, i.Before, i.After)).ToList(),
                context.ComposeImages?.BaselineCommit,
                context.RepositoryChanges is { } changes ? new RunRepositoryChangesDto(changes.WorkflowId, changes.FromVersion, changes.ToVersion) : null));
        })
        .WithName("getRun");

        // Read on demand, so the run's page loads without it: the repositories' text between the commits the run recorded.
        group.MapGet("/{id:guid}/diff", async Task<Results<Ok<RunDiffDto>, NotFound>> (Guid id, OctopushyDb db, RepositoryMirror mirror,
            WorkflowsMirrors workflows, CancellationToken ct) =>
        {
            var context = await db.Runs.AsNoTracking().Where(r => r.Id == id).Select(r => r.Context).FirstOrDefaultAsync(ct);
            if (context is null)
                return TypedResults.NotFound();
            return TypedResults.Ok(await RunDiff.BuildAsync(RunContext.Parse(context).RepositoryChanges, mirror, workflows, ct));
        })
        .WithName("getRunDiff");

        group.MapPost("/{id:guid}/steps/{stepId:guid}/approve", async (Guid id, Guid stepId, DecisionRequest request, HttpContext http, RunEngine engine, CancellationToken ct) =>
        {
            await engine.ApproveAsync(id, stepId, request.PlanSha256 ?? "", http.User.Identity!.Name!, request.Note, ct);
            return TypedResults.NoContent();
        })
        .WithName("approveStep");

        group.MapPost("/{id:guid}/steps/{stepId:guid}/reject", async (Guid id, Guid stepId, DecisionRequest request, HttpContext http, RunEngine engine, CancellationToken ct) =>
        {
            await engine.RejectAsync(id, stepId, http.User.Identity!.Name!, request.Note, ct);
            return TypedResults.NoContent();
        })
        .WithName("rejectStep");

        group.MapPost("/{id:guid}/cancel", async (Guid id, HttpContext http, RunEngine engine, CancellationToken ct) =>
        {
            await engine.CancelAsync(id, $"Cancelled by {http.User.Identity!.Name}.", ct);
            return TypedResults.NoContent();
        })
        .WithName("cancelRun");

        group.MapPost("/{id:guid}/force-stop", async (Guid id, HttpContext http, RunEngine engine, CancellationToken ct) =>
        {
            await engine.ForceStopAsync(id, http.User.Identity!.Name!, ct);
            return TypedResults.NoContent();
        })
        .WithName("forceStopRun");

        group.MapPost("/{id:guid}/retry-stage", async (Guid id, RunEngine engine, CancellationToken ct) =>
        {
            await engine.RetryStageAsync(id, ct);
            return TypedResults.NoContent();
        })
        .WithName("retryStage");

        group.MapPost("/{id:guid}/run-again", async (Guid id, Planner planner, CancellationToken ct) =>
            TypedResults.Ok(new StartedRun(await planner.RunAgainAsync(id, ct))))
        .WithName("runAgain");

        group.MapPost("/{id:guid}/close", async (Guid id, HttpContext http, RunEngine engine, CancellationToken ct) =>
        {
            await engine.CloseUncertainAsync(id, http.User.Identity!.Name!, ct);
            return TypedResults.NoContent();
        })
        .WithName("closeRun");

        api.MapGet("/attempts/{id:guid}/log", async Task<Results<Ok<LogDto>, NotFound>> (Guid id, long? after, int? limit, OctopushyDb db, AttemptLogStore logs, CancellationToken ct) =>
        {
            var status = await db.Attempts.AsNoTracking().Where(a => a.Id == id).Select(a => a.Status).FirstOrDefaultAsync(ct);
            if (status is null)
            {
                return TypedResults.NotFound();
            }

            var lines = await logs.ReadAsync(id, after ?? -1, Math.Clamp(limit ?? 2000, 1, 10000), ct);
            return TypedResults.Ok(new LogDto(lines, lines.Count > 0 ? lines[^1].Sequence : after ?? -1, AttemptStatuses.IsTerminal(status)));
        })
        .WithTags("Runs")
        .WithName("getAttemptLog");
    }

    private static void MapAgents(RouteGroupBuilder group)
    {
        group.MapGet("", async (OctopushyDb db, AgentConnections connections, WorkerReachability reachability, AgentUpdates updates, CancellationToken ct) =>
        {
            var agents = await db.Agents.AsNoTracking().OrderBy(a => a.Name).ToListAsync(ct);
            var work = (await db.Attempts.AsNoTracking()
                    .Where(a => a.AgentId != null && a.Step != null && (a.Status == AttemptStatuses.Assigned || a.Status == AttemptStatuses.Running))
                    .Select(a => new
                    {
                        AgentId = a.AgentId!.Value,
                        a.Step!.RunId,
                        a.Step.Run!.Number,
                        a.Step.Run.Operation,
                        a.Step.Run.ResourceId,
                        Step = a.Step.Name,
                        a.Status,
                        Since = a.StartedAt ?? a.AssignedAt ?? a.CreatedAt,
                    })
                    .ToListAsync(ct))
                .OrderBy(a => a.Since).ToList();
            var running = await db.Attempts.AsNoTracking()
                .Where(a => a.AgentId != null && (a.Status == AttemptStatuses.Assigned || a.Status == AttemptStatuses.Running))
                .GroupBy(a => a.AgentId!.Value)
                .Select(g => new { g.Key, Count = g.Count() })
                .ToDictionaryAsync(x => x.Key, x => x.Count, ct);
            var resourceIds = work.Select(w => w.ResourceId).Distinct().ToList();
            var addresses = await db.Resources.AsNoTracking().Where(r => resourceIds.Contains(r.Id)).Select(r => new { r.Id, r.Address })
                .ToDictionaryAsync(r => r.Id, r => r.Address, ct);
            var head = await updates.HeadAsync(db, ct);
            var assessed = await updates.AssessAsync(db, agents, head, ct);
            var names = await AgentUpdates.EndpointNamesAsync(db, head, ct);
            return TypedResults.Ok(agents.Select(a => new AgentDto(
                a.Id, a.Name, a.Labels, a.MaxConcurrency, a.Disabled, connections.IsConnected(a.Id), a.EnrolledAt, a.LastSeenAt,
                a.Version, a.Executors, a.ToolRuntime, a.CertificateExpiresAt, running.GetValueOrDefault(a.Id),
                work.Where(w => w.AgentId == a.Id).Select(w => new AgentWork(w.RunId, w.Number, w.Operation,
                    addresses.GetValueOrDefault(w.ResourceId) ?? "", w.Step, w.Status, w.Since)).ToList(),
                assessed[a.Id].Guest, assessed[a.Id].Update, a.Draining,
                connections.Get(a.Id)?.ReportsReachability ?? false,
                connections.Get(a.Id) is { } session
                    ? reachability.Snapshot(session).Select(e => names.TryGetValue((e.Kind, e.Endpoint), out var name)
                        ? e with { Name = name.Name, ResourceId = name.ResourceId }
                        : e).ToList()
                    : [],
                // What the agent said last, connected or not; its room only while connected, never a stale figure.
                connections.Get(a.Id)?.Unavailable ?? AgentAvailability.Deserialize(a.Unavailable),
                connections.Get(a.Id)?.Storage)).ToList());
        })
        .WithName("listAgents");

        // An update to the server's version through the agent's guest: see AgentUpdates and docs/worker-routing.md.
        group.MapPost("/{id:guid}/update", async Task<Results<NoContent, NotFound, ProblemHttpResult>> (Guid id, HttpContext http, AgentUpdates updates,
            CancellationToken ct) =>
        {
            var outcome = await updates.RequestAsync(id, http.User.Identity?.Name ?? "octopushy", ct);
            if (!outcome.Found)
                return TypedResults.NotFound();
            return outcome.Refused is { } refused ? TypedResults.Problem(title: refused, statusCode: 409) : TypedResults.NoContent();
        })
        .WithName("updateAgentVersion");

        // Back to the version the agent ran before its last update, through the same flow.
        group.MapPost("/{id:guid}/revert", async Task<Results<NoContent, NotFound, ProblemHttpResult>> (Guid id, HttpContext http, AgentUpdates updates,
            CancellationToken ct) =>
        {
            var outcome = await updates.RevertAsync(id, http.User.Identity?.Name ?? "octopushy", ct);
            if (!outcome.Found)
                return TypedResults.NotFound();
            return outcome.Refused is { } refused ? TypedResults.Problem(title: refused, statusCode: 409) : TypedResults.NoContent();
        })
        .WithName("revertAgentVersion");

        group.MapPost("/update", async (HttpContext http, AgentUpdates updates, CancellationToken ct) =>
        {
            await updates.RequestAllAsync(http.User.Identity?.Name ?? "octopushy", ct);
            return TypedResults.NoContent();
        })
        .WithName("updateAllAgents");

        group.MapDelete("/{id:guid}/update", async Task<Results<NoContent, ProblemHttpResult>> (Guid id, AgentUpdates updates, CancellationToken ct) =>
            await updates.CancelAsync(id, ct)
                ? TypedResults.NoContent()
                : TypedResults.Problem(title: "The update is under way and cannot be taken back; it ends when the agent is back or the update fails.", statusCode: 409))
        .WithName("cancelAgentUpdate");

        group.MapPatch("/{id:guid}", async Task<Results<NoContent, NotFound, ProblemHttpResult>> (Guid id, AgentUpdate update, RunEngine engine, AgentConnections connections, OrchestratorSignal signal, CancellationToken ct) =>
        {
            return await engine.ExecuteAsync<Results<NoContent, NotFound, ProblemHttpResult>>(async (db, _) =>
            {
                var agent = await db.Agents.FirstOrDefaultAsync(a => a.Id == id, ct);
                if (agent is null)
                {
                    return TypedResults.NotFound();
                }
                if (update.Labels is { } labels)
                {
                    if (labels.Any(l => !EnrollmentTokens.IsLabel(l)))
                    {
                        return TypedResults.Problem(title: "Labels are lowercase letters, digits, '.', '_', and '-'.", statusCode: 400);
                    }

                    agent.Labels = labels.Distinct().Order().ToArray();
                }

                if (update.MaxConcurrency is { } max)
                {
                    if (max is < 1 or > 64)
                    {
                        return TypedResults.Problem(title: "An agent runs between 1 and 64 attempts at once.", statusCode: 400);
                    }

                    agent.MaxConcurrency = max;
                }

                if (update.Disabled is { } disabled)
                {
                    if (disabled && await db.Attempts.AsNoTracking()
                        .Where(a => a.AgentId == id
                            && (a.Status == AttemptStatuses.Assigned || a.Status == AttemptStatuses.Running
                                || a.Mutating && a.Status == AttemptStatuses.Uncertain && a.Step!.Status == StepStatuses.Uncertain))
                        .OrderByDescending(a => a.Mutating)
                        .Select(a => new { a.Id, a.Action, Run = (long?)a.Step!.Run!.Number })
                        .FirstOrDefaultAsync(ct) is { } active)
                        return TypedResults.Problem(title: $"The agent is running or settling {active.Action} in "
                            + (active.Run is { } number ? $"run #{number}" : $"attempt {active.Id}")
                            + "; drain its work and inspect uncertain outcomes before disabling it.", statusCode: 409);
                    agent.Disabled = disabled;
                }
                if (update.Draining is { } draining && draining != agent.Draining)
                {
                    agent.Draining = draining;
                    // A pause set or lifted by a person is theirs from now on: the end of an update leaves it as they set it.
                    // Dispatch gives an agent being updated nothing either way (RunEngine.DispatchAsync).
                    agent.UpdatePaused = false;
                }

                await db.SaveChangesAsync(ct);
                if (agent.Disabled)
                {
                    connections.Disconnect(agent.Id);
                }

                signal.Wake();
                return TypedResults.NoContent();
            }, ct);
        })
        .WithName("updateAgent");

        group.MapDelete("/{id:guid}", (Guid id, RunEngine engine, AgentConnections connections, OrchestratorSignal signal, CancellationToken ct) =>
            engine.ExecuteAsync<Results<NoContent, ProblemHttpResult>>(async (db, _) =>
            {
                if (await db.Attempts.AnyAsync(a => a.AgentId == id
                    && (a.Status == AttemptStatuses.Assigned || a.Status == AttemptStatuses.Running
                        || a.Mutating && a.Status == AttemptStatuses.Uncertain && a.Step!.Status == StepStatuses.Uncertain), ct))
                {
                    return TypedResults.Problem(title: "The agent has running or unresolved mutating attempts; disable it, drain its work and inspect uncertain outcomes first.", statusCode: 409);
                }

                connections.Disconnect(id);
                await db.Agents.Where(a => a.Id == id).ExecuteDeleteAsync(ct);
                signal.Wake();
                return TypedResults.NoContent();
            }, ct))
        .WithName("deleteAgent");

        group.MapGet("/tokens", async (OctopushyDb db, CancellationToken ct) =>
            TypedResults.Ok((await db.EnrollmentTokens.AsNoTracking().OrderByDescending(t => t.CreatedAt).Take(100).ToListAsync(ct))
                .Select(t => new TokenDto(t.Id, t.Name, t.Labels, t.CreatedAt, t.ExpiresAt, t.UsedAt, t.AgentId)).ToList()))
            .WithName("listEnrollmentTokens");

        group.MapPost("/tokens", async Task<Results<Ok<CreatedToken>, ProblemHttpResult>> (TokenRequest request, OctopushyDb db, AgentCertificateAuthority ca, IOptions<OctopushyOptions> options, TimeProvider clock, CancellationToken ct) =>
        {
            var labels = request.Labels ?? [];
            if (labels.Any(l => !EnrollmentTokens.IsLabel(l)))
            {
                return TypedResults.Problem(title: "Labels are lowercase letters, digits, '.', '_', and '-'.", statusCode: 400);
            }

            var (token, value) = EnrollmentTokens.Create(db, ca, request.Name, labels, request.MaxConcurrency ?? 2,
                request.ExpiresInMinutes ?? options.Value.AgentChannel.EnrollmentTokenMinutes, clock.GetUtcNow());
            await db.SaveChangesAsync(ct);
            var server = options.Value.AgentChannel.PublicUrl ?? $"https://{System.Net.Dns.GetHostName()}:{options.Value.AgentChannel.Port}";
            var name = token.Name is null ? "" : $" --name {token.Name}";
            return TypedResults.Ok(new CreatedToken(token.Id, value, $"octopushy agent enroll --server {server} --token {value}{name}", token.ExpiresAt, ca.Fingerprint));
        })
        .WithName("createEnrollmentToken");

        group.MapDelete("/tokens/{id:guid}", async (Guid id, OctopushyDb db, CancellationToken ct) =>
        {
            await db.EnrollmentTokens.Where(t => t.Id == id && t.UsedAt == null).ExecuteDeleteAsync(ct);
            return TypedResults.NoContent();
        })
        .WithName("deleteEnrollmentToken");
    }

    private static void MapVariables(RouteGroupBuilder group)
    {
        group.MapGet("", async (VariableStore store, OctopushyDb db, RevisionCache revisions, CancellationToken ct) =>
        {
            var uses = await VariableUses.ByKeyAsync(db, revisions, ct);
            var plain = await VariableUses.PlainKeysAsync(db, revisions, ct);
            var entries = await store.ListAsync(ct);
            // A revoked version after the active one is no newer value to make active: only one that may still be used counts.
            var newer = await (from version in db.StoreVersions.AsNoTracking()
                               join entry in db.StoreEntries.AsNoTracking() on version.Key equals entry.Key
                               where version.Version > entry.CurrentVersion && version.RevokedAt == null
                               group version by version.Key into versions
                               select new { Key = versions.Key, Version = versions.Max(v => v.Version) })
                .ToDictionaryAsync(v => v.Key, v => v.Version, ct);
            var visible = new List<VariableDto>();
            foreach (var entry in entries.Where(e => !e.Key.StartsWith(VariableStore.SystemScope, StringComparison.Ordinal)))
            {
                var revoked = await db.StoreVersions.AnyAsync(v => v.Key == entry.Key && v.Version == entry.CurrentVersion && v.RevokedAt != null, ct);
                var value = entry.Visibility == Visibilities.Plain ? await store.GetPlainAsync(entry.Key, ct) : null;
                visible.Add(new VariableDto(
                    entry.Key,
                    entry.Visibility,
                    entry.Description,
                    entry.CurrentVersion,
                    entry.UpdatedAt,
                    value,
                    uses.GetValueOrDefault(entry.Key) ?? [],
                    entry.LatestVersion,
                    revoked,
                    // A secret is opened here only to count its lines; its value stays on the server.
                    entry.Visibility == Visibilities.Plain ? VariableStore.Lines(value) : await store.ActiveLinesAsync(entry.Key, ct),
                    newer.TryGetValue(entry.Key, out var newerVersion) ? newerVersion : null,
                    entry.PurgeExcluded,
                    plain.Contains(entry.Key)));
            }

            var known = entries.Select(e => e.Key).ToHashSet(StringComparer.Ordinal);
            var missing = uses.Where(u => !known.Contains(u.Key)).OrderBy(u => u.Key).Select(u => new MissingVariableDto(u.Key, u.Value, plain.Contains(u.Key))).ToList();
            var system = entries.Where(e => e.Key.StartsWith(VariableStore.SystemScope, StringComparison.Ordinal))
                .Select(e => new SystemVariableDto(e.Key, e.Visibility, e.UpdatedAt)).ToList();
            return TypedResults.Ok(new VariablesDto(visible, missing, system));
        })
        .WithName("listVariables");

        group.MapPut("", async (VariableUpdate update, HttpContext http, RunEngine engine, OrchestratorSignal signal, CancellationToken ct) =>
        {
            await engine.ExecuteAsync(async (db, services) =>
            {
                var store = services.GetRequiredService<VariableStore>();
                if (update.Value is not null)
                {
                    var existing = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == update.Key, ct);
                    await store.SetAsync(update.Key, update.Value, update.Visibility ?? existing?.Visibility ?? Visibilities.Secret, update.Description, ct,
                        actor: http.User.Identity?.Name ?? "administrator", note: update.Note, expectedCurrentVersion: update.ExpectedCurrentVersion);
                }
                else
                {
                    await store.DescribeAsync(update.Key, update.Description, ct, update.ExpectedCurrentVersion);
                }
                return true;
            }, ct);

            // Steps blocked on a missing secret can continue.
            signal.Wake();
            return TypedResults.NoContent();
        })
        .WithName("setVariable");

        // A secret cannot become plain in place: its versions were concealed, and a run pinned to one would be given it as public.
        // This deletes every one of them, once nothing holds them, and stores the new value as the next version, plain.
        group.MapPost("/make-plain", async (VariableMakePlain request, HttpContext http, RunEngine engine, RevisionCache revisions, OrchestratorSignal signal,
            CancellationToken ct) =>
        {
            await engine.ExecuteAsync(async (db, services) =>
            {
                VariableStore.CheckUserKey(request.Key);
                var versions = await db.StoreVersions.AsNoTracking().Where(v => v.Key == request.Key).Select(v => v.Version).ToListAsync(ct);
                var pinning = new List<string>();
                foreach (var version in versions)
                {
                    pinning.AddRange(await VariableUses.PinningAsync(db, revisions, request.Key, version, ct));
                }

                await services.GetRequiredService<VariableStore>().MakePlainAsync(request.Key, request.Value, pinning,
                    http.User.Identity?.Name ?? "administrator", request.Note, request.ExpectedCurrentVersion, ct);
                return true;
            }, ct);

            // Steps blocked on a host key stored as a secret can continue.
            signal.Wake();
            return TypedResults.NoContent();
        })
        .WithName("makeVariablePlain");

        group.MapDelete("", async (string key, HttpContext http, RunEngine engine, RevisionCache revisions, RepositoryMirror mirror, CancellationToken ct) =>
        {
            await engine.ExecuteAsync(async (db, services) =>
            {
                VariableStore.CheckUserKey(key);
                var holders = await VariableUses.HoldingAsync(db, revisions, mirror, key, ct);
                await services.GetRequiredService<VariableStore>().DeleteAsync(key, holders, http.User.Identity?.Name ?? "administrator", ct);
                return true;
            }, ct);
            return TypedResults.NoContent();
        })
        .WithName("deleteVariable");

        group.MapPost("/duplicate", async (VariableCopyRequest request, HttpContext http, RunEngine engine, OrchestratorSignal signal,
            ILoggerFactory loggers, CancellationToken ct) =>
        {
            var actor = http.User.Identity?.Name ?? "administrator";
            await engine.ExecuteAsync(async (_, services) =>
            {
                await services.GetRequiredService<VariableStore>().CopyAsync(
                    request.SourceKey, request.TargetKey, move: false, [], actor, request.ExpectedCurrentVersion, ct);
                return true;
            }, ct);
            loggers.CreateLogger("Octopushy.Server.Variables").LogInformation(
                "{User} duplicated {Source} to {Target}.", actor, request.SourceKey, request.TargetKey);
            signal.Wake();
            return TypedResults.NoContent();
        })
        .WithName("duplicateVariable");

        group.MapPost("/move", async (VariableCopyRequest request, HttpContext http, RunEngine engine, RevisionCache revisions,
            RepositoryMirror mirror, OrchestratorSignal signal, ILoggerFactory loggers, CancellationToken ct) =>
        {
            var actor = http.User.Identity?.Name ?? "administrator";
            await engine.ExecuteAsync(async (db, services) =>
            {
                VariableStore.CheckUserKey(request.SourceKey);
                VariableStore.CheckUserKey(request.TargetKey);
                var holders = await VariableUses.HoldingAsync(db, revisions, mirror, request.SourceKey, ct);
                await services.GetRequiredService<VariableStore>().CopyAsync(
                    request.SourceKey, request.TargetKey, move: true, holders, actor, request.ExpectedCurrentVersion, ct);
                return true;
            }, ct);
            loggers.CreateLogger("Octopushy.Server.Variables").LogInformation(
                "{User} moved {Source} to {Target}.", actor, request.SourceKey, request.TargetKey);
            signal.Wake();
            return TypedResults.NoContent();
        })
        .WithName("moveVariable");

        // Deletes each named secret as deleteVariable would; a key something still holds, or a plain one, is kept with the reason,
        // and the rest still go. A key already gone is in neither list.
        group.MapPost("/purge", async (VariablePurgeRequest request, HttpContext http, RunEngine engine, RevisionCache revisions, RepositoryMirror mirror,
            ILoggerFactory loggers, CancellationToken ct) =>
        {
            var keys = (request.Keys ?? []).Distinct(StringComparer.Ordinal).ToList();
            if (keys.Count is 0 or > 1000 || keys.Contains(null!))
            {
                throw new StoreException("Name between 1 and 1000 keys to purge, none of them null.");
            }

            var actor = http.User.Identity?.Name ?? "administrator";
            var result = await engine.ExecuteAsync(async (db, services) =>
            {
                var store = services.GetRequiredService<VariableStore>();
                var deleted = new List<string>();
                var kept = new List<KeptVariableDto>();
                foreach (var key in keys)
                {
                    try
                    {
                        VariableStore.CheckUserKey(key);
                        var entry = await db.StoreEntries.AsNoTracking().Where(e => e.Key == key)
                            .Select(e => new { e.Visibility, e.PurgeExcluded }).FirstOrDefaultAsync(ct);
                        if (entry is null)
                        {
                            continue;
                        }

                        if (entry.Visibility != Visibilities.Secret)
                        {
                            kept.Add(new KeptVariableDto(key, $"'{key}' is not a secret. Purge deletes only secrets."));
                            continue;
                        }

                        if (entry.PurgeExcluded)
                        {
                            kept.Add(new KeptVariableDto(key, $"'{key}' is excluded from purge. Include it again to purge it."));
                            continue;
                        }

                        var holders = await VariableUses.HoldingAsync(db, revisions, mirror, key, ct);
                        await store.DeleteAsync(key, holders, actor, ct);
                        deleted.Add(key);
                    }
                    catch (StoreException e)
                    {
                        kept.Add(new KeptVariableDto(key, e.Message));
                    }
                }

                return new VariablePurgeDto(deleted, kept);
            }, ct);
            loggers.CreateLogger("Octopushy.Server.Variables").LogInformation(
                "{User} purged {Keys}.", actor, string.Join(", ", result.Deleted));
            return TypedResults.Ok(result);
        })
        .WithName("purgeVariables");

        group.MapPost("/purge-exclusion", async (VariablePurgeExclusionRequest request, HttpContext http, RunEngine engine, ILoggerFactory loggers,
            CancellationToken ct) =>
        {
            await engine.ExecuteAsync(async (db, services) =>
            {
                await services.GetRequiredService<VariableStore>().ExcludeFromPurgeAsync(request.Key, request.Excluded, ct);
                return true;
            }, ct);
            loggers.CreateLogger("Octopushy.Server.Variables").LogInformation(
                "{User} set {Key} excluded from purge: {Excluded}.", http.User.Identity?.Name ?? "administrator", request.Key, request.Excluded);
            return TypedResults.NoContent();
        })
        .WithName("setVariablePurgeExclusion");

        group.MapPost("/reveal", async (VariableRevealRequest request, HttpContext http, VariableStore store, ILoggerFactory loggers, CancellationToken ct) =>
        {
            var keys = request.Keys.Distinct(StringComparer.Ordinal).ToList();
            if (keys.Count is 0 or > 1000)
            {
                throw new StoreException("Name between 1 and 1000 keys to reveal.");
            }
            var values = new List<RevealedVariableDto>(keys.Count);
            foreach (var key in keys)
            {
                values.Add(new RevealedVariableDto(key, await store.RevealAsync(key, ct)));
            }
            loggers.CreateLogger("Octopushy.Server.Variables").LogInformation(
                "{User} revealed the values of {Keys}.", http.User.Identity?.Name ?? "administrator", string.Join(", ", keys));
            return TypedResults.Ok(new VariableRevealDto(values));
        })
        .WithName("revealVariables");

        group.MapPost("/versions/reveal", async (VariableVersionRevealRequest request, HttpContext http, VariableStore store, ILoggerFactory loggers, CancellationToken ct) =>
        {
            var value = await store.RevealVersionAsync(request.Key, request.Version, ct)
                ?? throw new StoreException("The selected version does not exist.");
            loggers.CreateLogger("Octopushy.Server.Variables").LogInformation(
                "{User} revealed the value of {Key} v{Version}.", http.User.Identity?.Name ?? "administrator", request.Key, request.Version);
            return TypedResults.Ok(new RevealedVariableVersionDto(request.Key, request.Version, value));
        })
        .WithName("revealVariableVersion");

        group.MapDelete("/versions", async (string key, int version, HttpContext http, RunEngine engine, RevisionCache revisions, ILoggerFactory loggers, CancellationToken ct) =>
        {
            await engine.ExecuteAsync(async (db, services) =>
            {
                VariableStore.CheckUserKey(key);
                var pinning = await VariableUses.PinningAsync(db, revisions, key, version, ct);
                await services.GetRequiredService<VariableStore>().DeleteVersionAsync(key, version, pinning, ct);
                return true;
            }, ct);
            loggers.CreateLogger("Octopushy.Server.Variables").LogInformation(
                "{User} deleted {Key} v{Version}.", http.User.Identity?.Name ?? "administrator", key, version);
            return TypedResults.NoContent();
        })
        .WithName("deleteVariableVersion");

        group.MapPost("/candidates", async (VariableCandidateRequest request, RunEngine engine, CancellationToken ct) =>
        {
            var version = await engine.ExecuteAsync(async (_, services) =>
                await services.GetRequiredService<VariableStore>().StageAsync(request.Key, request.Value, request.Description, ct), ct);
            return TypedResults.Ok(new VariableCandidateDto(version));
        })
        .WithName("stageVariable");

        group.MapPost("/promote", async (VariablePromotionRequest request, HttpContext http, RunEngine engine, OrchestratorSignal signal, CancellationToken ct) =>
        {
            await engine.ExecuteAsync(async (_, services) =>
            {
                await services.GetRequiredService<VariableStore>().PromoteAsync(
                    request.Key, request.Version, request.ExpectedCurrentVersion, request.VerificationNote,
                    http.User.Identity?.Name ?? "administrator", ct);
                return true;
            }, ct);
            signal.Wake();
            return TypedResults.NoContent();
        })
        .WithName("promoteVariable");

        group.MapPost("/revoke", async (VariableRevocationRequest request, HttpContext http, RunEngine engine, OrchestratorSignal signal, CancellationToken ct) =>
        {
            await engine.ExecuteAsync(async (_, services) =>
            {
                await services.GetRequiredService<VariableStore>().RevokeAsync(
                    request.Key, request.Version, request.Reason, http.User.Identity?.Name ?? "administrator", ct);
                return true;
            }, ct);
            signal.Wake();
            return TypedResults.NoContent();
        })
        .WithName("revokeVariable");

        group.MapGet("/versions", async (string key, OctopushyDb db, RevisionCache revisions, CancellationToken ct) =>
        {
            VariableStore.CheckUserKey(key);
            var entry = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == key, ct)
                ?? throw new StoreException($"There is no entry '{key}'.");
            var versions = await db.StoreVersions.AsNoTracking().Where(v => v.Key == key).OrderByDescending(v => v.Version).ToListAsync(ct);
            var runs = await db.Runs.AsNoTracking().Select(r => new { r.Id, r.Number, r.Context, r.Status }).ToListAsync(ct);
            var releases = await (from release in db.SecretResolutions.AsNoTracking()
                                  join attempt in db.Attempts on release.AttemptId equals attempt.Id
                                  where release.Key == key
                                  select new { attempt.RunId, attempt.ResourceId, release.Version }).Distinct().ToListAsync(ct);
            var uses = new Dictionary<int, List<string>>();
            void Add(int version, string use)
            {
                if (!uses.TryGetValue(version, out var list))
                {
                    uses[version] = list = [];
                }
                if (!list.Contains(use))
                {
                    list.Add(use);
                }
            }
            foreach (var run in runs)
            {
                var released = releases.Where(r => r.RunId == run.Id).ToList();
                foreach (var release in released)
                {
                    Add(release.Version, $"run #{run.Number} ({run.Status}; resolved for assignment)");
                }
                var context = RunContext.Parse(run.Context);
                foreach (var (name, reference) in context.Secrets.Where(s => s.Value == key))
                {
                    if (context.SecretVersions.TryGetValue(name, out var pinned))
                    {
                        Add(pinned, $"run #{run.Number} ({run.Status})");
                    }
                    else if (context.RequestedSecretVersions.TryGetValue(name, out var requested))
                    {
                        Add(requested, $"run #{run.Number} ({run.Status}; requested)");
                    }
                    else if (released.Count == 0 && run.Status is not (RunStatuses.Succeeded or RunStatuses.Failed or RunStatuses.Cancelled))
                    {
                        Add(entry.CurrentVersion, $"run #{run.Number} ({run.Status}; not yet pinned)");
                    }
                }
            }
            // Observations belong to no run; their releases and pins are named by installation.
            var observed = releases.Where(r => r.RunId is null && r.ResourceId is not null).ToList();
            var waiting = await db.Attempts.AsNoTracking()
                .Where(a => a.StepId == null && a.ResourceId != null && a.Status == AttemptStatuses.Queued)
                .Select(a => new { a.ResourceId, a.Context })
                .ToListAsync(ct);
            var installationIds = observed.Select(r => r.ResourceId).Concat(waiting.Select(a => a.ResourceId)).Distinct().ToList();
            var installations = await db.Resources.AsNoTracking()
                .Where(r => installationIds.Contains(r.Id))
                .ToDictionaryAsync(r => r.Id, r => r.Address, ct);
            foreach (var release in observed)
            {
                Add(release.Version, $"observations of {installations.GetValueOrDefault(release.ResourceId!.Value, "a removed installation")} (resolved for assignment)");
            }
            foreach (var attempt in waiting)
            {
                var context = RunContext.Parse(attempt.Context!);
                foreach (var (name, _) in context.Secrets.Where(s => s.Value == key))
                {
                    if (context.SecretVersions.TryGetValue(name, out var pinned))
                    {
                        Add(pinned, $"observation of {installations.GetValueOrDefault(attempt.ResourceId!.Value, "a removed installation")} (queued)");
                    }
                }
            }

            var revision = await VariableUses.HeadRevisionAsync(db, ct);
            if (revision is not null)
            {
                var repository = await revisions.GetAsync(revision, ct);
                foreach (var use in repository.StoreUses.Where(u => u.Key == key))
                {
                    Add(use.Version ?? entry.CurrentVersion, $"definition {use.Consumer}");
                }
            }
            return TypedResults.Ok(versions.Select(v => new VariableVersionDto(
                v.Version,
                v.RevokedAt is not null ? "revoked" : v.Version == entry.CurrentVersion ? "active" : v.ActivatedAt is null ? "candidate" : "previous",
                v.CreatedAt, v.ActivatedAt, v.ActivatedBy, v.ActivationNote,
                v.RevokedAt, v.RevokedBy, v.RevocationNote,
                uses.GetValueOrDefault(v.Version) ?? [])).ToList());
        })
        .WithName("listVariableVersions");
    }

    private static async Task<RepositoryDto> RepositoryAsync(OctopushyDb db, Views views, CancellationToken ct, bool workflows = true, RepositorySync? sync = null)
    {
        // Read before the revision: a response never pairs a sync that has ended with the revision from before it.
        var progress = sync?.Progress;
        var settings = await db.RepositorySettings.AsNoTracking().Where(r => r.Id == 1).FirstOrDefaultAsync(ct) ?? new RepositorySettings();
        var credentialSet = await db.StoreEntries.AsNoTracking().AnyAsync(e => e.Key == RepositorySync.CredentialKey, ct);
        return new RepositoryDto(
            settings.Url,
            settings.Branch,
            settings.PollSeconds,
            settings.CredentialKind,
            settings.CredentialUsername,
            credentialSet,
            settings.LastFetchAt,
            settings.LastFetchError,
            settings.HeadCommit,
            await views.LatestRevisionAsync(ct),
            workflows ? await views.WorkflowsAsync(settings, ct) : null,
            views.WorkflowTrust(settings),
            progress is not null
                ? new RepositorySyncDto(progress.Phase, progress.StartedAt, progress.Commit, progress.Subject, progress.Author)
                : null);
    }
}
