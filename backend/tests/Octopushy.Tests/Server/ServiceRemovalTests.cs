using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Google.Protobuf;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Octopushy.Agent.V1;
using Octopushy.Server.Agents;
using Octopushy.Server.Data;
using Octopushy.Server.Inventory;
using Octopushy.Server.Orchestration;
using Octopushy.Server.Store;
using Octopushy.Tests.Definitions;
using Repository = Octopushy.Tests.Definitions.ServiceDefinitionTests;

namespace Octopushy.Tests.Server;

/// <summary>Deleting a service's folder removes what its workflow declares, in reverse stage order, or detaches it.</summary>
public class ServiceRemovalTests(PostgresFixture postgres) : IClassFixture<PostgresFixture>
{
    private const string Guest = ServiceDefinitionTests.Guest;
    private const string Service = ServiceDefinitionTests.Address;
    private const string Folder = "labs/home/proxmox/korriban/guests/krb-app-01/services/web";
    private const string ServiceFile = ServiceDefinitionTests.ServiceFile;
    private const string Password = "a-web-password";

    private static TestRepository RemovableRepository(string servicePolicy = "")
    {
        var service = string.IsNullOrEmpty(servicePolicy) ? Repository.Service : Repository.Service + "\n" + servicePolicy;
        var test = Repository.Repository(service);
        test.Write("modules/ansible/web/remove.yml", "- hosts: all\n");
        var workflowPath = Path.Combine(test.Root, "workflows/web/workflow.yaml");
        var workflow = File.ReadAllText(workflowPath).Replace("playbook: deploy.yml", "playbook: deploy.yml\n    remove: remove.yml");
        test.Write("workflows/web/workflow.yaml", workflow);
        return test;
    }

    private static Artifact State(long serial, string lineage = "lineage")
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new { version = 4, serial, lineage, resources = new[] { new { name = "r" } } });
        return new Artifact { Name = TofuStateStore.ArtifactName, Content = ByteString.CopyFrom(bytes), Sha256 = ArtifactStore.Sha256(bytes) };
    }

    private static (JsonObject Outputs, Artifact Artifact) Preview(string playbook = "deploy.yml", string action = "deploy", string content = "a preview")
    {
        var bytes = Encoding.UTF8.GetBytes(content);
        return (new JsonObject { ["action"] = action, ["playbook"] = playbook, ["tasks"] = new JsonArray() },
            new Artifact { Name = AssignmentBuilder.PreviewArtifact, Content = ByteString.CopyFrom(bytes), Sha256 = ArtifactStore.Sha256(bytes) });
    }

    private static async Task<(FakeAgent Agent, HttpClient Http, string AppliedCommit)> DeployedAsync(ServerHarness server)
    {
        await server.SetSecretAsync("web/password", Password);
        var (_, agent, http) = await ConfigureRunTests.ProvisionedAsync(server);
        await server.Services.GetRequiredService<Planner>().ScheduleConfigurationsAsync(CancellationToken.None);
        await ConfigureRunTests.PreviewAsync(agent);
        await agent.ReportAsync(await agent.NextAsync("run"), Outcome.Succeeded, ConfigureRunTests.Recap());
        await server.TickAsync();

        await server.Services.GetRequiredService<Planner>().SchedulePipelinesAsync(CancellationToken.None);
        await agent.ReportAsync(await agent.NextAsync("preview"), Outcome.Succeeded, FakeAgent.Plan(create: 1), artifacts: FakeAgent.PlanArtifact());
        var (outputs, artifact) = Preview();
        await agent.ReportAsync(await agent.NextAsync("preview"), Outcome.Succeeded, outputs, artifacts: artifact);
        await server.TickAsync();
        var deploy = await server.LatestRunAsync(Service, Operations.Pipeline);
        var gate = deploy.Steps.Single(s => s.Name == StepNames.Approval);
        if (gate.Status == StepStatuses.AwaitingApproval)
            (await http.PostAsJsonAsync($"/api/runs/{deploy.Id}/steps/{gate.Id}/approve", new { planSha256 = gate.PlanSha256 })).EnsureSuccessStatusCode();
        await agent.ReportAsync(await agent.NextAsync("apply"), Outcome.Succeeded, new JsonObject(), artifacts: State(1));
        await agent.ReportAsync(await agent.NextAsync("run"), Outcome.Succeeded, ConfigureRunTests.Recap());
        await server.TickAsync();
        return (agent, http, deploy.Commit!);
    }

    [Fact]
    public async Task A_deleted_service_folder_runs_removable_stages_in_reverse_order_under_one_approval_and_retires_the_service()
    {
        var test = RemovableRepository("policy:\n  approval: automatic\n  destructive: manual\n");
        await using var server = await ServerHarness.StartAsync(postgres, test);
        var (agent, http, applied) = await DeployedAsync(server);
        using var _ = http;

        test.Delete(Folder);
        server.Commit("Remove the service");
        await server.SyncAsync();

        var resource = await server.ResourceAsync(Service);
        Assert.NotNull(resource.MissingSince);
        var run = await server.LatestRunAsync(Service, Operations.Retire);
        Assert.Equal(applied, run.Commit);
        Assert.NotNull(RunContext.Parse(run.Context).DefinitionRemovedIn);
        Assert.Equal(
            [("deploy", StepNames.Preview), ("expose", StepNames.Plan), (null, StepNames.Approval), ("deploy", StepNames.Playbook), ("expose", StepNames.Apply)],
            run.Steps.OrderBy(s => s.Ordinal).Select(s => (s.Stage, s.Name)));

        // Stage 1 in reverse order: Ansible remove preview.
        var preview = await agent.NextAsync("preview");
        Assert.Equal("ansible", preview.Executor);
        var previewInput = JsonNode.Parse(preview.InputJson)!;
        Assert.Equal("remove.yml", previewInput["playbook"]!.GetValue<string>());
        Assert.Equal("remove", previewInput["action"]!.GetValue<string>());
        var (previewOut, previewArtifact) = Preview("remove.yml", "remove", "remove preview");
        await agent.ReportAsync(preview, Outcome.Succeeded, previewOut, artifacts: previewArtifact);

        // Stage 2 in reverse order: OpenTofu destroy plan.
        var plan = await agent.NextAsync("preview");
        Assert.Equal("opentofu", plan.Executor);
        Assert.True(JsonNode.Parse(plan.InputJson)!["destroy"]!.GetValue<bool>());
        await agent.ReportAsync(plan, Outcome.Succeeded, FakeAgent.Plan(delete: 1), artifacts: FakeAgent.PlanArtifact("destroy"));
        await server.TickAsync();

        // Destructive policy is manual, so it waits for one approval covering both stages.
        run = await server.LatestRunAsync(Service, Operations.Retire);
        Assert.Equal(RunStatuses.AwaitingApproval, run.Status);
        var approval = run.Steps.Single(s => s.Name == StepNames.Approval);
        (await http.PostAsJsonAsync($"/api/runs/{run.Id}/steps/{approval.Id}/approve", new { planSha256 = approval.PlanSha256 })).EnsureSuccessStatusCode();

        // Apply in reverse order: Ansible remove playbook, then OpenTofu destroy apply.
        var playbook = await agent.NextAsync("run");
        Assert.Equal("ansible", playbook.Executor);
        Assert.Equal("remove.yml", JsonNode.Parse(playbook.InputJson)!["playbook"]!.GetValue<string>());
        await agent.ReportAsync(playbook, Outcome.Succeeded, ConfigureRunTests.Recap());

        var apply = await agent.NextAsync("apply");
        Assert.Equal("opentofu", apply.Executor);
        Assert.True(JsonNode.Parse(apply.InputJson)!["destroy"]!.GetValue<bool>());
        await agent.ReportAsync(apply, Outcome.Succeeded, new JsonObject(), artifacts: State(2));
        await server.TickAsync();

        resource = await server.ResourceAsync(Service);
        Assert.NotNull(resource.RetiredAt);
        Assert.Equal(RunStatuses.Succeeded, (await server.LatestRunAsync(Service, Operations.Retire)).Status);
        var guest = await server.ResourceAsync(Guest);
        Assert.Empty((await http.GetFromJsonAsync<JsonObject>($"/api/guests/{guest.Id}"))!["services"]!.AsArray());

        // Later revisions do not propose another removal.
        server.Commit("Unrelated");
        await server.SyncAsync();
        Assert.Equal(1, await server.QueryAsync(db => db.Runs.CountAsync(r => r.ResourceId == resource.Id && r.Operation == Operations.Retire)));
    }

    [Fact]
    public async Task Restoring_a_service_folder_cancels_a_pending_removal_and_plan_removal_reproposes_after_cancel()
    {
        var test = RemovableRepository();
        await using var server = await ServerHarness.StartAsync(postgres, test);
        var (agent, http, applied) = await DeployedAsync(server);
        using var _ = http;

        test.Delete(Folder);
        server.Commit("Delete service");
        await server.SyncAsync();
        var first = await server.LatestRunAsync(Service, Operations.Retire);
        await agent.NextAsync("preview");

        // Restoring the folder cancels the pending removal even with identical inputs.
        test.Write(ServiceFile, Repository.Service);
        server.Commit("Restore service");
        await server.SyncAsync();
        var restored = await server.ResourceAsync(Service);
        Assert.Null(restored.MissingSince);
        Assert.Null(restored.RetiredAt);
        Assert.Equal(RunStatuses.Cancelled, (await server.QueryAsync(db => db.Runs.SingleAsync(r => r.Id == first.Id))).Status);

        // Deleting a second time proposes a new removal; cancelling it lets Plan removal propose again.
        test.Delete(Folder);
        server.Commit("Delete service again");
        await server.SyncAsync();
        var second = await server.LatestRunAsync(Service, Operations.Retire);
        Assert.NotEqual(first.Id, second.Id);
        await server.Engine.CancelAsync(second.Id, "ops", CancellationToken.None);

        var view = (await http.GetFromJsonAsync<JsonObject>($"/api/services/{restored.Id}"))!;
        Assert.True(view["removable"]!.GetValue<bool>());
        var replanned = await http.PostAsync($"/api/services/{restored.Id}/remove", null);
        replanned.EnsureSuccessStatusCode();
        var started = (await replanned.Content.ReadFromJsonAsync<JsonObject>())!["runId"]!.GetValue<Guid>();
        var third = await server.QueryAsync(db => db.Runs.SingleAsync(r => r.Id == started));
        Assert.Equal(Operations.Retire, third.Operation);
        Assert.Equal(applied, third.Commit);
        Assert.Equal(HttpStatusCode.Conflict, (await http.PostAsync($"/api/services/{restored.Id}/remove", null)).StatusCode);
    }

    [Fact]
    public async Task Detaching_a_missing_service_cancels_removal_deletes_state_and_forgets_it()
    {
        var test = RemovableRepository();
        await using var server = await ServerHarness.StartAsync(postgres, test);
        var (agent, http, _) = await DeployedAsync(server);
        using var _ = http;
        var resource = await server.ResourceAsync(Service);
        Assert.True(await server.QueryAsync(db => db.TofuStates.AnyAsync(s => s.ResourceId == resource.Id)));

        test.Delete(Folder);
        server.Commit("Delete service");
        await server.SyncAsync();
        var removal = await server.LatestRunAsync(Service, Operations.Retire);
        await agent.NextAsync("preview");

        // Wrong address is refused.
        Assert.Equal(HttpStatusCode.Conflict, (await http.PostAsJsonAsync($"/api/services/{resource.Id}/detach", new { address = "wrong" })).StatusCode);

        // Matching address detaches, cancels the non-mutating removal, deletes OpenTofu state, and hides it from inventory.
        var detached = await http.PostAsJsonAsync($"/api/services/{resource.Id}/detach", new { address = Service });
        Assert.Equal(HttpStatusCode.NoContent, detached.StatusCode);

        var updated = await server.ResourceAsync(Service);
        Assert.NotNull(updated.RetiredAt);
        Assert.NotNull(updated.DetachedAt);
        Assert.Equal("ops", updated.DetachedBy);
        Assert.Equal(RunStatuses.Cancelled, (await server.QueryAsync(db => db.Runs.SingleAsync(r => r.Id == removal.Id))).Status);
        Assert.False(await server.QueryAsync(db => db.TofuStates.AnyAsync(s => s.ResourceId == resource.Id)));

        var view = (await http.GetFromJsonAsync<JsonObject>($"/api/services/{resource.Id}"))!;
        Assert.Equal("detached", view["service"]!["status"]!.GetValue<string>());
        Assert.Equal("ops", view["detachedBy"]!.GetValue<string>());
        var guest = await server.ResourceAsync(Guest);
        Assert.Empty((await http.GetFromJsonAsync<JsonObject>($"/api/guests/{guest.Id}"))!["services"]!.AsArray());
    }

    [Fact]
    public async Task Adding_a_remove_playbook_lets_an_already_deployed_service_be_removed_without_redeploying()
    {
        const string ansibleOnly = "schemaVersion: 1\nworkflow: two-webs@1\nsecrets:\n  web_password: { store: web/password }\n";
        var test = Repository.Repository(ansibleOnly);
        await using var server = await ServerHarness.StartAsync(postgres, test);
        await server.SetSecretAsync("web/password", Password);
        var (_, agent, http) = await ConfigureRunTests.ProvisionedAsync(server);
        using var _ = http;
        await server.Services.GetRequiredService<Planner>().ScheduleConfigurationsAsync(CancellationToken.None);
        await ConfigureRunTests.PreviewAsync(agent);
        await agent.ReportAsync(await agent.NextAsync("run"), Outcome.Succeeded, ConfigureRunTests.Recap());
        await server.TickAsync();

        // Deploy while the workflow has no remove playbook yet.
        await server.Services.GetRequiredService<Planner>().SchedulePipelinesAsync(CancellationToken.None);
        for (var i = 0; i < 2; i++)
        {
            var (outputs, artifact) = Preview(content: $"s{i}");
            await agent.ReportAsync(await agent.NextAsync("preview"), Outcome.Succeeded, outputs, artifacts: artifact);
        }
        for (var i = 0; i < 2; i++)
            await agent.ReportAsync(await agent.NextAsync("run"), Outcome.Succeeded, ConfigureRunTests.Recap());
        await server.TickAsync();

        // Add remove.yml to the workflow and sync (without redeploying the service), then delete the folder.
        test.Write("modules/ansible/web/remove.yml", "- hosts: all\n");
        test.Write("workflows/two-webs/workflow.yaml", """
            schemaVersion: 1
            version: "1.0"
            manages: service
            secrets: [web_password]
            stages:
              - { name: one, executor: ansible, root: ../../modules/ansible/web, playbook: deploy.yml, remove: remove.yml }
              - { name: two, executor: ansible, root: ../../modules/ansible/web, playbook: deploy.yml }
            """);
        server.Commit("Add remove playbook");
        await server.SyncAsync();
        var updatedCommit = await server.QueryAsync(db => db.Revisions.OrderByDescending(r => r.Sequence).Select(r => r.Commit).FirstAsync());

        test.Delete(Folder);
        server.Commit("Delete the service");
        await server.SyncAsync();

        var removal = await server.LatestRunAsync(Service, Operations.Retire);
        Assert.Equal(updatedCommit, removal.Commit);
        Assert.Equal([("one", StepNames.Preview), (null, StepNames.Approval), ("one", StepNames.Playbook)],
            removal.Steps.OrderBy(s => s.Ordinal).Select(s => (s.Stage, s.Name)));
    }
}
