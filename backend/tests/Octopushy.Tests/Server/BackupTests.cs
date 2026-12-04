using System.Formats.Tar;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Octopushy.Server.Agents;
using Octopushy.Server.Backups;
using Octopushy.Server.Data;
using Octopushy.Server.Git;
using Octopushy.Server.Notifications;
using Octopushy.Server.Store;

namespace Octopushy.Tests.Server;

/// <summary>Backups taken from one installation and restored into a new one with another key. See docs/backups.md.</summary>
public class BackupTests(PostgresFixture postgres) : IClassFixture<PostgresFixture>
{
    private const string Passphrase = "a passphrase for the fixture";
    private const string Username = "fixture-trust";
    private const string Password = "synthetic trust password";

    private const string HostKeyPin = "ED25519 SHA256:fixture-host-key-fingerprint\n";

    /// <summary>What no part of a backup without secrets may hold, in any section, decoded or not.</summary>
    private static readonly string[] SecretPlaintexts = ["secret one", "secret two", "PRIVATE KEY", "git token", "hooks.example/x"];

    private static readonly Guid Guest = Guid.Parse("01938f5e-0000-7000-8000-000000000001");
    private static readonly Guid Agent = Guid.Parse("01938f5e-0000-7000-8000-000000000002");

    /// <summary>A source installation with something of every kind a backup holds, and a run in flight.</summary>
    private static async Task<(ServerHarness Server, string Token, byte[] State1, byte[] State2)> SourceAsync(PostgresFixture postgres)
    {
        var source = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var console = await source.SignedInClientAsync();
        var created = (await (await console.PostAsJsonAsync("/api/auth/operator-tokens", new { name = "cli", expiresInDays = 30 })).Content
            .ReadFromJsonAsync<JsonObject>())!;
        var now = DateTimeOffset.UtcNow;
        var attempt1 = Guid.NewGuid();
        var attempt2 = Guid.NewGuid();
        byte[] state1 = Encoding.UTF8.GetBytes($$"""{"version":4,"serial":1,"lineage":"{{Guest}}","resources":[]}""");
        byte[] state2 = Encoding.UTF8.GetBytes($$"""{"version":4,"serial":2,"lineage":"{{Guest}}","resources":[{"type":"proxmox_vm"}]}""");
        await source.WithDbAsync(async db =>
        {
            db.Resources.Add(new Resource
            {
                Id = Guest,
                Address = "home/korriban/media",
                Kind = ResourceKinds.Guest,
                Lab = "home",
                ParentAddress = "home/korriban",
                BoundInstallation = "home/korriban",
                BoundVmid = 120,
                BoundAt = now,
                LastRevisionId = Guid.NewGuid(),
                ReservedInstallation = "home/korriban",
                ReservedNode = "pve",
                ReservedVmid = 121,
                ReservedAt = now,
            });
            db.GuestConfigurations.Add(new GuestConfiguration { ResourceId = Guest, AppliedHash = "applied", AppliedRevisionId = Guid.NewGuid() });
            db.GuestAccessKeys.Add(new GuestAccessKey { ResourceId = Guest, Version = 1, PublicKey = "ssh-ed25519 AAAA", Fingerprint = "SHA256:x", Bootstrap = true, CreatedAt = now });
            db.InstallationTrusts.Add(new InstallationTrust { Address = "home/korriban", Endpoints = ["https://pve:8006"], TrustedAt = now, TrustedBy = Username });
            db.Agents.Add(new AgentRecord
            {
                Id = Agent,
                Name = "korriban",
                EnrolledAt = now,
                CertificateSerial = "abc123",
                CertificateExpiresAt = now.AddDays(30),
                UpdateState = AgentUpdateStates.Updating,
                UpdateChangeId = Guid.NewGuid(),
            });
            db.UptimeChecks.Add(new UptimeCheck { Key = "https://media.example", Up = true, Since = now, CheckedAt = now, Agent = "korriban" });
            db.ServiceIcons.Add(new ServiceIcon { ResourceId = Guest, Name = "jellyfin.svg", SetAt = now });
            db.Webhooks.Add(new WebhookState { Enabled = true, Host = "hooks.example", Kinds = [NotificationKinds.RunFailed], Position = 3, UpdatedAt = now });
            db.TofuStates.Add(new TofuState { ResourceId = Guest, LockAttemptId = attempt1 });
            db.Notifications.Add(new Notification { Kind = NotificationKinds.RunFailed, Title = "earlier", CreatedAt = now });
            await db.SaveChangesAsync();
        });
        await using (var scope = source.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<OctopushyDb>();
            var states = scope.ServiceProvider.GetRequiredService<TofuStateStore>();
            Assert.Null(await states.WriteAsync(attempt1, Guest, state1, CancellationToken.None));
            await db.SaveChangesAsync();
            (await db.TofuStates.SingleAsync()).LockAttemptId = attempt2;
            Assert.Null(await states.WriteAsync(attempt2, Guest, state2, CancellationToken.None));
            await db.SaveChangesAsync();

            var store = scope.ServiceProvider.GetRequiredService<VariableStore>();
            await store.SetAsync("lab/plain", "plain one", Visibilities.Plain, "A plain value", CancellationToken.None);
            await store.SetAsync("lab/plain", "plain two", Visibilities.Plain, "A plain value", CancellationToken.None);
            await store.SetAsync("lab/secret", "secret one", Visibilities.Secret, null, CancellationToken.None);
            await store.StageAsync("lab/secret", "secret two", null, CancellationToken.None);
            await store.PromoteAsync("lab/secret", 2, 1, "checked", Username, CancellationToken.None);
            await store.RevokeAsync("lab/secret", 1, "rotated", Username, CancellationToken.None);
            await store.SetAsync("lab/gone", "deleted value", Visibilities.Secret, null, CancellationToken.None);
            await store.SetAsync("lab/gone", "deleted again", Visibilities.Secret, null, CancellationToken.None);
            await store.DeleteAsync("lab/gone", [], Username, CancellationToken.None);
            await store.SetInternalAsync(RepositorySync.CredentialKey, "git token", Visibilities.Secret, null, CancellationToken.None);
            await store.SetInternalAsync(GuestAccessCredentials.Key(Guest), "PRIVATE KEY", Visibilities.Secret, null, CancellationToken.None);
            await store.SetInternalAsync(Webhook.UrlKey, "https://hooks.example/x", Visibilities.Secret, null, CancellationToken.None);
            await ContainerHostKeys.RecordAsync(store, Guest, HostKeyPin, CancellationToken.None);
        }

        await source.WithDbAsync(async db =>
        {
            db.Runs.Add(new Run { Id = Guid.NewGuid(), ResourceId = Guest, Operation = Operations.Provision, Reason = "manual", Status = RunStatuses.Uncertain, CreatedAt = now });
            await db.SaveChangesAsync();
        });
        return (source, created["token"]!.GetValue<string>(), state1, state2);
    }

    private static async Task<byte[]> BackupAsync(ServerHarness server, bool includeSecrets = true, string passphrase = Passphrase)
    {
        await using var scope = server.Services.CreateAsyncScope();
        using var output = new MemoryStream();
        await scope.ServiceProvider.GetRequiredService<SystemBackups>().ExportAsync(output, passphrase, includeSecrets, Username, CancellationToken.None);
        return output.ToArray();
    }

    private static async Task<BackupManifest> RestoreAsync(ServerHarness server, byte[] file, string passphrase = Passphrase)
    {
        await using var scope = server.Services.CreateAsyncScope();
        await using var content = await BackupCipher.OpenAsync(new MemoryStream(file), passphrase, CancellationToken.None);
        return await scope.ServiceProvider.GetRequiredService<SystemBackups>().RestoreAsync(content, CancellationToken.None);
    }

    private static async Task<T> InScopeAsync<T>(ServerHarness server, Func<IServiceProvider, Task<T>> action)
    {
        await using var scope = server.Services.CreateAsyncScope();
        return await action(scope.ServiceProvider);
    }

    [Fact]
    public async Task A_backup_restores_into_a_new_installation_with_another_key_and_reads_back_through_the_store()
    {
        var (source, token, state1, state2) = await SourceAsync(postgres);
        await using var _ = source;
        var fingerprint = source.Services.GetRequiredService<AgentCertificateAuthority>().Fingerprint;
        var file = await BackupAsync(source);

        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        Assert.NotEqual(await File.ReadAllBytesAsync(Path.Combine(source.DataDirectory, "keys", "kek")),
            await File.ReadAllBytesAsync(Path.Combine(target.DataDirectory, "keys", "kek")));
        var manifest = await RestoreAsync(target, file);

        Assert.True(manifest.IncludesSecrets);
        Assert.Empty(manifest.OmittedKeys);
        Assert.Equal(Username, manifest.CreatedBy);
        Assert.Equal(RunStatuses.Uncertain, Assert.Single(manifest.UnsettledRuns).Status);
        await InScopeAsync(target, async services =>
        {
            var store = services.GetRequiredService<VariableStore>();
            Assert.Equal(("plain two", 2), await store.GetAsync("lab/plain", CancellationToken.None));
            Assert.Equal("plain one", await store.RevealVersionAsync("lab/plain", 1, CancellationToken.None));
            Assert.Equal(("secret two", 2), await store.GetAsync("lab/secret", CancellationToken.None));
            Assert.Null(await store.GetVersionInternalAsync("lab/secret", 1, CancellationToken.None));
            Assert.Equal("secret one", await store.RevealVersionAsync("lab/secret", 1, CancellationToken.None));
            Assert.Equal(("git token", 1), await store.GetAsync(RepositorySync.CredentialKey, CancellationToken.None));
            Assert.Equal(("PRIVATE KEY", 1), await store.GetAsync(GuestAccessCredentials.Key(Guest), CancellationToken.None));
            Assert.Equal((HostKeyPin, 1), await store.GetAsync(ContainerHostKeys.Key(Guest), CancellationToken.None));
            // A deleted key goes on after its last version.
            Assert.Equal(3, await store.NextVersionAsync("lab/gone", CancellationToken.None));

            var db = services.GetRequiredService<OctopushyDb>();
            var envelope = services.GetRequiredService<Envelope>();
            var versions = await db.TofuStateVersions.AsNoTracking().OrderBy(v => v.Version).ToListAsync();
            Assert.Equal([state1, state2], versions.Select(v => envelope.Open(v.Ciphertext, v.WrappedKey, TofuStateStore.Context(v))));
            var state = await db.TofuStates.AsNoTracking().SingleAsync();
            Assert.Equal((2, null), (state.HeadVersion, state.LockAttemptId));
            await services.GetRequiredService<TofuStateStore>().RollBackAsync(Guest, 1, 2, "fixture", CancellationToken.None);

            var guest = await db.Resources.AsNoTracking().SingleAsync(r => r.Id == Guest);
            Assert.Equal((120, "home/korriban", null, null, null), (guest.BoundVmid, guest.BoundInstallation, guest.ReservedVmid, guest.ReservedAt, guest.LastRevisionId));
            Assert.Null((await db.GuestConfigurations.AsNoTracking().SingleAsync()).AppliedRevisionId);
            var agent = await db.Agents.AsNoTracking().SingleAsync();
            Assert.Equal((Agent, true, null, null), (agent.Id, agent.Draining, agent.UpdateState, agent.UpdateChangeId));
            Assert.Single(await db.GuestAccessKeys.ToListAsync());
            Assert.Single(await db.InstallationTrusts.ToListAsync());
            Assert.Equal("jellyfin.svg", (await db.ServiceIcons.SingleAsync()).Name);
            Assert.True((await db.UptimeChecks.SingleAsync()).Up);
            Assert.Empty(await db.Runs.ToListAsync());

            // Notifications go on from the backup's ids, and the webhook sends what is told from now on.
            var told = await db.Notifications.AsNoTracking().SingleAsync();
            Assert.Equal(NotificationKinds.SystemRestored, told.Kind);
            Assert.Equal(manifest.LastNotificationId + 1, told.Id);
            var webhook = await db.Webhooks.AsNoTracking().SingleAsync();
            Assert.Equal(manifest.LastNotificationId, webhook.Position);
            Assert.Equal([NotificationKinds.RunFailed], webhook.Kinds);
            return 0;
        });

        // What the server loaded at start is replaced when it starts again.
        await target.RestartFixtureAsync();
        Assert.Equal(fingerprint, target.Services.GetRequiredService<AgentCertificateAuthority>().Fingerprint);
        Assert.False(File.Exists(Path.Combine(target.DataDirectory, "setup-code")));
        using var client = target.CreateClient();
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsJsonAsync("/api/auth/login", new { username = Username, password = Password })).StatusCode);
        using var cli = target.CreateClient();
        cli.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        Assert.Equal(HttpStatusCode.OK, (await cli.GetAsync("/api/inventory")).StatusCode);
    }

    [Fact]
    public async Task A_backup_without_secrets_leaves_out_secret_values_and_system_keys_and_lists_them()
    {
        var (source, _, state1, state2) = await SourceAsync(postgres);
        await using var _1 = source;
        var file = await BackupAsync(source, includeSecrets: false);

        // Nothing in the file holds a secret, whichever section it would have leaked into.
        var leaked = (await RowsAsync(file)).SelectMany(r => Strings(r.Row).Select(text => (r.Section, text)))
            .Where(x => SecretPlaintexts.Any(secret => x.text.Contains(secret, StringComparison.Ordinal))).ToList();
        Assert.True(leaked.Count == 0, $"A backup without secrets holds secret values in {string.Join(", ", leaked.Select(x => x.Section).Distinct())}.");

        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var manifest = await RestoreAsync(target, file);

        Assert.False(manifest.IncludesSecrets);
        Assert.Equal(
            BackupRegistry.ServerMadeKeys.Concat([GuestAccessCredentials.Key(Guest), RepositorySync.CredentialKey, Webhook.UrlKey, "lab/secret"])
                .Order(StringComparer.Ordinal),
            manifest.OmittedKeys);
        await InScopeAsync(target, async services =>
        {
            var store = services.GetRequiredService<VariableStore>();
            Assert.Equal(("plain two", 2), await store.GetAsync("lab/plain", CancellationToken.None));
            Assert.Null(await store.GetAsync("lab/secret", CancellationToken.None));
            Assert.Null(await store.GetAsync(RepositorySync.CredentialKey, CancellationToken.None));
            // A key entered again does not reuse a version number the old value had.
            Assert.Equal(3, await store.NextVersionAsync("lab/secret", CancellationToken.None));

            var db = services.GetRequiredService<OctopushyDb>();
            // The containers' host-key pins are public fingerprints, and kept: nothing could read them again.
            Assert.Equal((HostKeyPin, 1), await store.GetAsync(ContainerHostKeys.Key(Guest), CancellationToken.None));
            Assert.Equal([ContainerHostKeys.Key(Guest)],
                await db.StoreEntries.Where(e => e.Key.StartsWith("system/")).Select(e => e.Key).ToListAsync());
            var omitted = manifest.OmittedKeys.ToList();
            Assert.Empty(await db.StoreVersions.Where(v => omitted.Contains(v.Key)).Select(v => v.Key).ToListAsync());
            var envelope = services.GetRequiredService<Envelope>();
            var versions = await db.TofuStateVersions.AsNoTracking().OrderBy(v => v.Version).ToListAsync();
            Assert.Equal([state1, state2], versions.Select(v => envelope.Open(v.Ciphertext, v.WrappedKey, TofuStateStore.Context(v))));
            Assert.Empty(await db.Agents.ToListAsync());
            Assert.Empty(await db.GuestAccessKeys.ToListAsync());
            Assert.Empty(await db.Webhooks.ToListAsync());
            Assert.Single(await db.Users.ToListAsync());
            Assert.Single(await db.Resources.ToListAsync());
            return 0;
        });

        // With no agent restored, the server makes a CA of its own.
        await target.RestartFixtureAsync();
        Assert.NotEqual(source.Services.GetRequiredService<AgentCertificateAuthority>().Fingerprint,
            target.Services.GetRequiredService<AgentCertificateAuthority>().Fingerprint);
    }

    /// <summary>What a new installation holds; a refused restore leaves it exactly so.</summary>
    private static Task<string> SnapshotAsync(ServerHarness server) => server.QueryAsync(async db =>
    {
        var entries = await db.StoreEntries.AsNoTracking().OrderBy(e => e.Key).Select(e => e.Key + "@" + e.CurrentVersion).ToListAsync();
        var versions = await db.StoreVersions.AsNoTracking().OrderBy(v => v.Key).Select(v => Convert.ToHexString(v.Ciphertext)).ToListAsync();
        var users = await db.Users.CountAsync();
        var settings = await db.RepositorySettings.CountAsync();
        var told = await db.Notifications.CountAsync();
        return $"{string.Join(",", entries)}|{string.Join(",", versions)}|{users}|{settings}|{told}";
    });

    [Fact]
    public async Task A_damaged_backup_or_a_wrong_passphrase_is_told_and_changes_nothing()
    {
        var (source, _, _, _) = await SourceAsync(postgres);
        await using var _1 = source;
        var file = await BackupAsync(source);
        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var before = await SnapshotAsync(target);
        var header = 12 + System.Buffers.Binary.BinaryPrimitives.ReadInt32BigEndian(file.AsSpan(8)) + 32;

        var flippedPart = file.ToArray();
        flippedPart[^40] ^= 1;
        var flippedHeader = file.ToArray();
        flippedHeader[20] ^= 1;
        foreach (var (damaged, passphrase, failure) in new[]
        {
            (file, "not the passphrase", BackupFailures.WrongPassphrase),
            (file[..^7], Passphrase, BackupFailures.Truncated),
            (file[..(header + 5 + Math.Min(BackupCipher.ChunkSize + 16, file.Length - header - 5) - 1)], Passphrase, BackupFailures.Truncated),
            (flippedPart, Passphrase, BackupFailures.Corrupt),
            (flippedHeader, Passphrase, BackupFailures.DamagedHeader),
        })
        {
            var error = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(target, damaged, passphrase));
            Assert.Equal(failure, error.Failure);
            Assert.Equal(before, await SnapshotAsync(target));
        }
    }

    [Fact]
    public async Task A_restore_into_an_installation_with_data_is_refused_and_changes_nothing()
    {
        var (source, _, _, _) = await SourceAsync(postgres);
        await using var _1 = source;
        var file = await BackupAsync(source);

        await using var withVariable = await ServerHarness.StartAsync(postgres, withSecrets: true);
        var before = await SnapshotAsync(withVariable);
        var refused = await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(withVariable, file));
        Assert.Equal(BackupFailures.NotEmpty, refused.Failure);
        Assert.Contains("store_entries", refused.Message);
        Assert.Equal(before, await SnapshotAsync(withVariable));

        // The source itself has an account.
        before = await SnapshotAsync(source);
        Assert.Equal(BackupFailures.NotEmpty, (await Assert.ThrowsAsync<BackupException>(() => RestoreAsync(source, file))).Failure);
        Assert.Equal(before, await SnapshotAsync(source));
    }

    [Fact]
    public async Task Only_a_signed_in_operator_who_gives_their_password_downloads_a_backup()
    {
        var (source, token, _, _) = await SourceAsync(postgres);
        await using var _1 = source;
        var console = await source.SignedInClientAsync();

        using var cli = source.CreateClient();
        cli.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        Assert.Equal(HttpStatusCode.Unauthorized,
            (await cli.PostAsJsonAsync("/api/system/backup", new { password = Password, passphrase = Passphrase, includeSecrets = true })).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await cli.GetAsync("/api/system/backup")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,
            (await console.PostAsJsonAsync("/api/system/backup", new { password = "not the password", passphrase = Passphrase, includeSecrets = true })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await console.PostAsJsonAsync("/api/system/backup", new { password = Password, passphrase = "short", includeSecrets = true })).StatusCode);
        Assert.Equal(0, await source.QueryAsync(db => db.Notifications.CountAsync(n => n.Kind == NotificationKinds.BackupCreated)));

        var summary = (await console.GetFromJsonAsync<JsonObject>("/api/system/backup"))!;
        Assert.Equal(1, summary["secretEntries"]!.GetValue<int>());
        Assert.Equal(5, summary["systemKeys"]!.GetValue<int>());
        Assert.Equal(1, summary["agents"]!.GetValue<int>());
        Assert.Equal(RunStatuses.Uncertain, summary["unsettledRuns"]![0]!["status"]!.GetValue<string>());

        var response = await console.PostAsJsonAsync("/api/system/backup", new { password = Password, passphrase = Passphrase, includeSecrets = false });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/octet-stream", response.Content.Headers.ContentType!.MediaType);
        Assert.Matches(new Regex(@"^octopushy-\d{8}-\d{6}\.opyb$"), response.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
        var file = await response.Content.ReadAsByteArrayAsync();
        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var manifest = await RestoreAsync(target, file);
        Assert.False(manifest.IncludesSecrets);
        Assert.Equal(Username, manifest.CreatedBy);
        var told = await source.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.BackupCreated));
        Assert.Equal($"Backup taken by {Username}, without secrets", told.Title);
    }

    /// <summary>The restore as the setup page sends it: the setup code in its header, the passphrase field, then the file.</summary>
    private static HttpRequestMessage RestoreRequest(byte[] file, string passphrase, string? setupCode, bool fileFirst = false)
    {
        var form = new MultipartFormDataContent();
        var parts = new (HttpContent Content, string Name, string? FileName)[]
        {
            (new StringContent(passphrase), "passphrase", null),
            (new ByteArrayContent(file), "file", "backup.opyb"),
        };
        foreach (var (content, name, fileName) in fileFirst ? parts.Reverse() : parts)
        {
            if (fileName is null)
                form.Add(content, name);
            else
                form.Add(content, name, fileName);
        }

        var request = new HttpRequestMessage(HttpMethod.Post, "/api/setup/restore") { Content = form };
        if (setupCode is not null)
            request.Headers.Add(BackupEndpoints.SetupCodeHeader, setupCode);
        return request;
    }

    [Fact]
    public async Task Once_an_account_exists_the_restore_endpoint_answers_404_whatever_is_sent()
    {
        await using var server = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var code = (await File.ReadAllTextAsync(Path.Combine(server.DataDirectory, "setup-code"))).Trim();
        await server.SignedInClientAsync();
        using var client = server.CreateClient();
        // The code that was right before setup, and a body that is no backup at all: the account alone decides.
        var response = await client.SendAsync(RestoreRequest(new byte[1024 * 1024], Passphrase, code));
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task The_setup_page_restores_with_the_setup_code_and_the_server_stops_after_answering()
    {
        var (source, _, _, _) = await SourceAsync(postgres);
        await using var _1 = source;
        var file = await BackupAsync(source);

        using (var signedIn = source.CreateClient())
            Assert.Equal(HttpStatusCode.NotFound, (await signedIn.SendAsync(RestoreRequest(file, Passphrase, "ANYCODE"))).StatusCode);

        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var code = (await File.ReadAllTextAsync(Path.Combine(target.DataDirectory, "setup-code"))).Trim();
        using var client = target.CreateClient();
        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(RestoreRequest(file, Passphrase, "WRONGCODE"))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(RestoreRequest(file, Passphrase, null))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.SendAsync(RestoreRequest(file, Passphrase, code, fileFirst: true))).StatusCode);
        var wrong = await client.SendAsync(RestoreRequest(file, "not the passphrase", code));
        Assert.Equal(HttpStatusCode.BadRequest, wrong.StatusCode);
        Assert.Equal(BackupFailures.Type(BackupFailures.WrongPassphrase), (await wrong.Content.ReadFromJsonAsync<JsonObject>())!["type"]!.GetValue<string>());
        Assert.Equal(0, await target.QueryAsync(db => db.Users.CountAsync()));

        var stopping = new TaskCompletionSource();
        target.Services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping.Register(() => stopping.TrySetResult());
        var restored = await client.SendAsync(RestoreRequest(file, Passphrase, code));
        Assert.Equal(HttpStatusCode.OK, restored.StatusCode);
        var summary = (await restored.Content.ReadFromJsonAsync<JsonObject>())!;
        Assert.True(summary["includesSecrets"]!.GetValue<bool>());
        Assert.Equal(1, summary["counts"]!["users"]!.GetValue<int>());
        await stopping.Task.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.False(File.Exists(Path.Combine(target.DataDirectory, "setup-code")));
    }

    [Fact]
    public async Task Failed_restores_have_their_own_rate_limit_and_leave_sign_in_alone()
    {
        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        using var client = target.CreateClient();
        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 11; i++)
            statuses.Add((await client.SendAsync(RestoreRequest([1, 2, 3], Passphrase, "WRONGCODE"))).StatusCode);
        Assert.Equal([.. Enumerable.Repeat(HttpStatusCode.Forbidden, 10), HttpStatusCode.TooManyRequests], statuses);
        // Sign-in counts apart: setting up the account still works from the same address.
        await target.SignedInClientAsync();
    }

    /// <summary>The entries of a backup's archive, in order, read with its passphrase.</summary>
    private static async Task<List<(string Name, TarEntryType Type, byte[] Content)>> EntriesAsync(byte[] file)
    {
        await using var content = await BackupCipher.OpenAsync(new MemoryStream(file), Passphrase, CancellationToken.None);
        using var plain = new MemoryStream();
        await content.CopyToAsync(plain);
        plain.Position = 0;
        var entries = new List<(string, TarEntryType, byte[])>();
        using var tar = new TarReader(plain);
        while (await tar.GetNextEntryAsync(copyData: true) is { } entry)
        {
            using var data = new MemoryStream();
            if (entry.DataStream is not null)
                await entry.DataStream.CopyToAsync(data);
            entries.Add((entry.Name, entry.EntryType, data.ToArray()));
        }

        return entries;
    }

    /// <summary>Encrypts entries with the fixture's passphrase, as a backup would: a hostile archive inside a valid file.</summary>
    private static async Task<byte[]> ArchiveAsync(IEnumerable<(string Name, TarEntryType Type, byte[] Content)> entries)
    {
        using var output = new MemoryStream();
        await using (var encrypted = await BackupCipher.StartAsync(output, Passphrase, CancellationToken.None))
        {
            var tar = new TarWriter(encrypted, TarEntryFormat.Pax, leaveOpen: true);
            foreach (var (name, type, content) in entries)
            {
                var entry = new PaxTarEntry(type, name);
                if (type == TarEntryType.SymbolicLink)
                    entry.LinkName = "/etc/passwd";
                else
                    entry.DataStream = new MemoryStream(content);
                await tar.WriteEntryAsync(entry);
            }

            await tar.DisposeAsync();
            await encrypted.FinishAsync(CancellationToken.None);
        }

        return output.ToArray();
    }

    /// <summary>Every row of every section, with the section it is in.</summary>
    private static async Task<List<(string Section, JsonObject Row)>> RowsAsync(byte[] file) =>
        (await EntriesAsync(file)).Where(e => e.Name.StartsWith("sections/", StringComparison.Ordinal))
            .SelectMany(e => Encoding.UTF8.GetString(e.Content).Split('\n', StringSplitOptions.RemoveEmptyEntries)
                .Select(line => (e.Name.Split('/')[1], JsonNode.Parse(line)!.AsObject())))
            .ToList();

    /// <summary>Every text a row holds, a sealed value's base64 decoded.</summary>
    private static IEnumerable<string> Strings(JsonObject row)
    {
        foreach (var (name, value) in row)
        {
            if (value is JsonValue text && text.TryGetValue<string>(out var s))
            {
                yield return s;
                if (name == BackupSection.ValueField)
                    yield return Encoding.UTF8.GetString(Convert.FromBase64String(s));
            }
            else if (value is not null)
            {
                yield return value.ToJsonString();
            }
        }
    }

    [Fact]
    public async Task A_hostile_archive_inside_a_valid_file_is_refused_and_changes_nothing()
    {
        var (source, _, _, _) = await SourceAsync(postgres);
        await using var _1 = source;
        var entries = await EntriesAsync(await BackupAsync(source));
        var manifestAt = entries.FindIndex(e => e.Name == SystemBackups.ManifestName);
        Assert.Equal(entries.Count - 1, manifestAt);
        var manifest = JsonNode.Parse(entries[manifestAt].Content)!;
        int At(string section) => entries.FindIndex(e => e.Name == $"sections/{section}/00001.jsonl");
        byte[] Manifest(Action<JsonNode> change)
        {
            var copy = manifest.DeepClone();
            change(copy);
            return Encoding.UTF8.GetBytes(copy.ToJsonString());
        }

        JsonNode Section(JsonNode m, string name) => m["sections"]!.AsArray().Single(s => s!["name"]!.GetValue<string>() == name)!;
        List<(string, TarEntryType, byte[])> Swapped(int a, int b)
        {
            var copy = entries.ToList();
            (copy[a], copy[b]) = (copy[b], copy[a]);
            return copy;
        }

        var cases = new Dictionary<string, IEnumerable<(string, TarEntryType, byte[])>>
        {
            ["an extra entry"] = [("notes.txt", TarEntryType.RegularFile, "hello"u8.ToArray()), .. entries],
            ["an unknown section"] = [.. entries[..manifestAt], ("sections/runs/00001.jsonl", TarEntryType.RegularFile, "{}\n"u8.ToArray()), entries[manifestAt]],
            ["sections out of order"] = Swapped(At("repository-settings"), At("installation-trusts")),
            ["an entry after the manifest"] = [.. entries, entries[At("users")]],
            ["a row count the manifest does not have"] = [.. entries[..manifestAt], (SystemBackups.ManifestName, TarEntryType.RegularFile,
                Manifest(m => Section(m, "users")["rows"] = 2))],
            ["a hash the manifest does not have"] = [.. entries[..manifestAt], (SystemBackups.ManifestName, TarEntryType.RegularFile,
                Manifest(m => Section(m, "users")["sha256"] = new string('0', 64)))],
            ["a symbolic link"] = [("sections/users/00001.jsonl", TarEntryType.SymbolicLink, []), .. entries.Where(e => e.Name != "sections/users/00001.jsonl")],
            ["no manifest"] = entries[..manifestAt],
        };

        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var before = await SnapshotAsync(target);
        foreach (var (name, hostile) in cases)
        {
            var error = await Assert.ThrowsAsync<BackupException>(async () => await RestoreAsync(target, await ArchiveAsync(hostile)));
            Assert.True(error.Failure == BackupFailures.Corrupt, $"{name}: {error.Failure} {error.Message}");
            Assert.Equal(before, await SnapshotAsync(target));
        }

        // The same entries, untouched, restore.
        await RestoreAsync(target, await ArchiveAsync(entries));
    }

    [Fact]
    public async Task A_section_larger_than_one_file_restores_whole()
    {
        await using var source = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var attempts = new[] { Guid.NewGuid(), Guid.NewGuid() };
        await source.WithDbAsync(async db =>
        {
            db.Resources.Add(new Resource { Id = Guest, Address = "home/korriban/media", Kind = ResourceKinds.Guest, Lab = "home" });
            db.TofuStates.Add(new TofuState { ResourceId = Guest, LockAttemptId = attempts[0] });
            await db.SaveChangesAsync();
        });
        // Each state's base64 is over the 4 MiB a file of rows holds, so each version is a file of its own.
        var states = Enumerable.Range(1, 2).Select(serial => Encoding.UTF8.GetBytes(
            $$"""{"version":4,"serial":{{serial}},"lineage":"{{Guest}}","resources":[],"padding":"{{new string((char)('a' + serial), 3 * 1024 * 1024 + 7)}}"}""")).ToArray();
        await InScopeAsync(source, async services =>
        {
            var db = services.GetRequiredService<OctopushyDb>();
            var store = services.GetRequiredService<TofuStateStore>();
            for (var i = 0; i < states.Length; i++)
            {
                (await db.TofuStates.SingleAsync()).LockAttemptId = attempts[i];
                Assert.Null(await store.WriteAsync(attempts[i], Guest, states[i], CancellationToken.None));
                await db.SaveChangesAsync();
            }

            return 0;
        });
        await source.SignedInClientAsync();
        var file = await BackupAsync(source);

        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var manifest = await RestoreAsync(target, file);
        var section = manifest.Sections.Single(s => s.Name == "tofu-state-versions");
        Assert.Equal((2, 2), (section.Rows, section.Parts));
        await InScopeAsync(target, async services =>
        {
            var db = services.GetRequiredService<OctopushyDb>();
            var envelope = services.GetRequiredService<Envelope>();
            var versions = await db.TofuStateVersions.AsNoTracking().OrderBy(v => v.Version).ToListAsync();
            Assert.Equal(states, versions.Select(v => envelope.Open(v.Ciphertext, v.WrappedKey, TofuStateStore.Context(v))));
            return 0;
        });
    }
}
