using System.Text.Json.Nodes;
using Octopushy.Server.Changes;
using Octopushy.Server.Data;

namespace Octopushy.Tests.Server;

/// <summary>What a form's values become in the file, without a server.</summary>
public class ChangeComposerTests
{
    private const string File = "labs/home/proxmox/korriban/guests/krb-app-01/guest.yaml";

    [Fact]
    public void An_untouched_null_in_a_section_the_form_sends_back_stays()
    {
        const string text = "schemaVersion: 1\nworkflow: test-vm@1\ninputs: { feature: null, note: old }\n";
        var inputs = new JsonObject { ["feature"] = null, ["note"] = "new" };
        var composed = ChangeComposer.Compose(new ChangeRequest(Guid.NewGuid(), new string('a', 40), Inputs: inputs), Guid.NewGuid(),
            ResourceKinds.Guest, "home/korriban/krb-app-01", File, "labs/home/proxmox/korriban/guests/krb-app-01", text, []);
        Assert.Equal("schemaVersion: 1\nworkflow: test-vm@1\ninputs: { feature: null, note: new }\n", composed.NewText);
        Assert.Equal("krb-app-01: note old → new", composed.Subject);
    }

    [Fact]
    public void Composes_service_remove_and_detach_changes_deleting_only_the_service_folder()
    {
        const string serviceFile = "labs/home/proxmox/korriban/guests/krb-app-01/services/web/service.yaml";
        const string folder = "labs/home/proxmox/korriban/guests/krb-app-01/services/web";
        var tree = new[]
        {
            new Octopushy.Server.Git.TreeFile(serviceFile, "100644", "blob", 20),
            new Octopushy.Server.Git.TreeFile($"{folder}/docker-compose.yml", "100644", "blob", 30),
            new Octopushy.Server.Git.TreeFile("labs/home/proxmox/korriban/guests/krb-app-01/guest.yaml", "100644", "blob", 40),
        };
        var removed = ChangeComposer.Compose(new ChangeRequest(Guid.NewGuid(), new string('a', 40), Kind: ChangeKinds.Remove), Guid.NewGuid(),
            ResourceKinds.Service, "home/korriban/krb-app-01/web", serviceFile, folder, "schemaVersion: 1\n", tree);
        Assert.Equal(ChangeKinds.Remove, removed.Kind);
        Assert.Equal("web: remove the service", removed.Subject);
        Assert.Equal([serviceFile, $"{folder}/docker-compose.yml"], removed.Files);

        var detached = ChangeComposer.Compose(new ChangeRequest(Guid.NewGuid(), new string('a', 40), Kind: ChangeKinds.Detach), Guid.NewGuid(),
            ResourceKinds.Service, "home/korriban/krb-app-01/web", serviceFile, folder, "schemaVersion: 1\n", tree);
        Assert.Equal(ChangeKinds.Detach, detached.Kind);
        Assert.Equal("web: detach the service, keeping what it deployed", detached.Subject);
        Assert.Equal([serviceFile, $"{folder}/docker-compose.yml"], detached.Files);
    }
}
