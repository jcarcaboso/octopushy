using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Octopushy.Agent.V1;
using Octopushy.Server.Api;
using Octopushy.Server.Data;
using Octopushy.Server.Inventory;
using Octopushy.Server.Orchestration;
using Octopushy.Tests.Definitions;

namespace Octopushy.Tests.Server;

/// <summary>
/// A guest's configure run may report structured disk usage via <c>octopushy_disk</c>. Octopushy keeps the latest valid
/// report on the guest, exposes it on <c>GET /api/guests/{id}</c>, and clears it if the machine is replaced.
/// </summary>
public class GuestDiskReportTests(PostgresFixture postgres) : IClassFixture<PostgresFixture>
{
    private const string GuestAddress = "home/korriban/krb-app-01";

    private const string DiskOutcomes = """
        outcomes:
          reported:
            description: What the disk report found.
            result: succeeded
            promote: false
        """;

    private static JsonObject SampleDisk() => new()
    {
        ["filesystem"] = new JsonObject
        {
            ["path"] = "/",
            ["type"] = "btrfs",
            ["size"] = 322_015_170_560L,
            ["free"] = 154_833_584_128L,
        },
        ["t3"] = new JsonObject
        {
            ["state"] = "known",
            ["threads"] = 84,
            ["paths"] = 91,
        },
        ["totals"] = new JsonObject
        {
            ["node"] = new JsonObject { ["eligible"] = 214_748_364L, ["kept"] = 3_650_722_201L },
            ["containers"] = new JsonObject { ["eligible"] = 322_122_547L, ["kept"] = 8_804_682_956L },
            ["rust"] = new JsonObject { ["eligible"] = 0L, ["kept"] = 208_198_475_776L },
        },
        ["kept_by_reason"] = new JsonObject
        {
            ["T3 thread"] = 206_373_175_296L,
            ["process"] = 9_448_928_051L,
            ["Git"] = 644_245_094L,
        },
        ["largest_eligible"] = new JsonArray
        {
            "0.3 GiB podman unused images",
            "0.2 GiB /home/ops/projects/web/node_modules",
        },
        ["largest_kept"] = new JsonArray
        {
            "48.6 GiB /home/ops/.t3/worktrees/vaulty/t3-91a4/target: a T3 thread was active 4h ago",
        },
        ["deleted_open"] = new JsonArray
        {
            "1.8 GiB /var/tmp/build.log (pid 4812)",
        },
    };

    [Fact]
    public async Task A_disk_report_outcome_saves_the_report_on_the_guest_and_returns_it_in_guest_detail()
    {
        using var repo = GuestConfigurationTests.Repository(extraWorkflow: DiskOutcomes);
        repo.Write("modules/ansible/app/disk-report.yml", "- hosts: all\n");
        var wfPath = Path.Combine(repo.Root, "workflows/app/workflow.yaml");
        repo.Write("workflows/app/workflow.yaml", File.ReadAllText(wfPath).Replace(
            "actions:\n",
            "actions:\n  disk-report:\n    stage: setup\n    playbook: disk-report.yml\n    destructive: false\n"));
        await using var server = await ServerHarness.StartAsync(postgres, repo);
        await ConfigureRunTests.SetKeysAsync(server);
        var http = await server.SignedInClientAsync();
        var agent = await server.ConnectAgentAsync("home");

        var guestId = await ProvisionAndSetupAsync(server, http, agent);

        // Before any disk-report run, DiskReport is null.
        var before = await http.GetFromJsonAsync<GuestDetailDto>($"/api/guests/{guestId}");
        Assert.NotNull(before);
        Assert.Null(before.DiskReport);

        // Start disk-report and settle it with outcome=reported (promote: false) and outputs.disk.
        var start = await http.PostAsJsonAsync($"/api/guests/{guestId}/configure", new ConfigureGuestRequest("disk-report"));
        start.EnsureSuccessStatusCode();
        var started = await start.Content.ReadFromJsonAsync<StartedRun>();
        Assert.NotNull(started);

        await WorkAsync(server, agent, diskOnRun: SampleDisk());

        var after = await http.GetFromJsonAsync<GuestDetailDto>($"/api/guests/{guestId}");
        Assert.NotNull(after?.DiskReport);
        var report = after.DiskReport;
        Assert.Equal(started.RunId, report.RunId);
        Assert.Equal("disk-report", report.Action);
        Assert.Equal("/", report.Filesystem.Path);
        Assert.Equal("btrfs", report.Filesystem.Type);
        Assert.Equal(322_015_170_560L, report.Filesystem.SizeBytes);
        Assert.Equal(154_833_584_128L, report.Filesystem.FreeBytes);
        Assert.Equal(214_748_364L + 322_122_547L, report.ReclaimableBytes);
        Assert.Equal("T3 thread", report.KeptByReason[0].Reason);
        Assert.Equal(84, report.T3?.Threads);
        Assert.Equal("0.3 GiB", report.LargestEligible[0].SizeText);
        Assert.Equal("podman unused images", report.LargestEligible[0].Path);
        Assert.Equal("/home/ops/.t3/worktrees/vaulty/t3-91a4/target", report.LargestKept[0].Path);
        Assert.Equal("a T3 thread was active 4h ago", report.LargestKept[0].Detail);
        Assert.Single(report.DeletedOpen);

        // A malformed disk payload does not erase the previous valid report.
        var invalid = await http.PostAsJsonAsync($"/api/guests/{guestId}/configure", new ConfigureGuestRequest("disk-report"));
        invalid.EnsureSuccessStatusCode();
        await WorkAsync(server, agent, diskOnRun: new JsonObject { ["filesystem"] = new JsonObject { ["size"] = -1, ["free"] = 5 } });

        var stillThere = await http.GetFromJsonAsync<GuestDetailDto>($"/api/guests/{guestId}");
        Assert.Equal(started.RunId, stillThere?.DiskReport?.RunId);
    }

    [Fact]
    public void Hostile_or_invalid_disk_payloads_are_rejected()
    {
        var runId = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;

        Assert.Null(GuestDiskReport.Parse(new JsonObject(), runId, 1, "disk-report", now));
        Assert.Null(GuestDiskReport.Parse(new JsonObject
        {
            ["filesystem"] = new JsonObject { ["size"] = 0, ["free"] = 0 },
        }, runId, 1, "disk-report", now));
        Assert.Null(GuestDiskReport.Parse(new JsonObject
        {
            ["filesystem"] = new JsonObject { ["size"] = 100, ["free"] = 200 },
        }, runId, 1, "disk-report", now));
        Assert.Null(GuestDiskReport.Read("{ not valid json"));
    }

    private static async Task<Guid> ProvisionAndSetupAsync(ServerHarness server, HttpClient http, FakeAgent agent)
    {
        await server.SyncAndTrustAsync(http);
        await WorkAsync(server, agent, diskOnRun: null);
        await using var scope = server.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<OctopushyDb>();
        return await db.Resources.Where(r => r.Address == GuestAddress).Select(r => r.Id).SingleAsync();
    }

    private static async Task WorkAsync(ServerHarness server, FakeAgent agent, JsonObject? diskOnRun)
    {
        var planner = server.Services.GetRequiredService<Planner>();
        var idle = 0;
        for (var i = 0; i < 40 && idle < 2; i++)
        {
            await server.TickAsync();
            await planner.ScheduleConfigurationsAsync(CancellationToken.None);
            await server.TickAsync();
            var assignments = agent.TakeAssignments();
            idle = assignments.Count == 0 ? idle + 1 : 0;
            foreach (var assignment in assignments)
            {
                switch (assignment.Executor, assignment.Action)
                {
                    case ("opentofu", "preview"):
                        await agent.ReportAsync(assignment, Outcome.Succeeded, FakeAgent.Plan(create: 1), artifacts: FakeAgent.PlanArtifact());
                        break;
                    case ("ansible", "preview"):
                        var (outputs, artifact) = ConfigureRunTests.Preview();
                        await agent.ReportAsync(assignment, Outcome.Succeeded, outputs, artifacts: artifact);
                        break;
                    case ("ansible", "run"):
                        var recap = ConfigureRunTests.Recap();
                        if (diskOnRun is not null)
                        {
                            recap["outcome"] = "reported";
                            recap["detail"] = "Could free 0.5 GiB.";
                            recap["disk"] = diskOnRun.DeepClone();
                        }

                        await agent.ReportAsync(assignment, Outcome.Succeeded, recap);
                        break;
                    default:
                        await agent.ReportAsync(assignment, Outcome.Succeeded);
                        break;
                }
            }
        }

        Assert.True(idle >= 2, "The work did not settle.");
    }
}
