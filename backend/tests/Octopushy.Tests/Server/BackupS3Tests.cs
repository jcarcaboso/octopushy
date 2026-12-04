using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json.Nodes;
using Amazon.Runtime;
using Amazon.S3;
using Amazon.S3.Model;
using DotNet.Testcontainers.Builders;
using DotNet.Testcontainers.Containers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Octopushy.Server.Backups;
using Octopushy.Server.Data;
using Octopushy.Server.Notifications;
using Octopushy.Server.Store;

namespace Octopushy.Tests.Server;

/// <summary>
/// An S3-compatible object store in a disposable container. MinIO no longer publishes its images, so this is a community build
/// of the same server, pinned by its release. Each test makes its own buckets and users.
/// </summary>
public sealed class MinioFixture : IAsyncLifetime
{
    public const string Image = "docker.io/pgsty/minio:RELEASE.2026-08-04T00-00-00Z";
    public const string RootUser = "octopushy-root";
    public const string RootPassword = "octopushy-root-secret";
    private static readonly Lazy<Task<IContainer>> Shared = new(() => StartAsync());

    public IContainer Container { get; private set; } = null!;

    public async Task InitializeAsync() => Container = await Shared.Value;

    // The container outlives each class; it is disposed when the test run's process exits.
    public Task DisposeAsync() => Task.CompletedTask;

    /// <summary>Starts a server; with <paramref name="certificate"/>, it answers https with that certificate.</summary>
    public static async Task<IContainer> StartAsync(X509Certificate2? certificate = null)
    {
        var builder = new ContainerBuilder(Image)
            .WithEnvironment("MINIO_ROOT_USER", RootUser)
            .WithEnvironment("MINIO_ROOT_PASSWORD", RootPassword)
            .WithPortBinding(9000, true)
            .WithWaitStrategy(Wait.ForUnixContainer().UntilMessageIsLogged("API: "));
        if (certificate is null)
            builder = builder.WithCommand("server", "/data");
        else
        {
            var key = certificate.GetECDsaPrivateKey()!.ExportPkcs8PrivateKeyPem();
            builder = builder.WithCommand("server", "/data", "--certs-dir", "/certs")
                .WithResourceMapping(System.Text.Encoding.ASCII.GetBytes(certificate.ExportCertificatePem()), "/certs/public.crt")
                .WithResourceMapping(System.Text.Encoding.ASCII.GetBytes(key), "/certs/private.key");
        }

        var container = builder.Build();
        await container.StartAsync();
        AppDomain.CurrentDomain.ProcessExit += (_, _) => container.DisposeAsync().AsTask().GetAwaiter().GetResult();
        var scheme = certificate is null ? "http" : "https";
        await McAsync(container, "alias", "set", "local", $"{scheme}://127.0.0.1:9000", RootUser, RootPassword);
        return container;
    }

    public string Endpoint => EndpointOf(Container);

    public static string EndpointOf(IContainer container, string scheme = "http") => $"{scheme}://{container.Hostname}:{container.GetMappedPublicPort(9000)}";

    public static async Task<string> McAsync(IContainer container, params string[] args)
    {
        var result = await container.ExecAsync(["mc", "--insecure", .. args]);
        Assert.True(result.ExitCode == 0, $"mc {string.Join(' ', args)} failed: {result.Stdout} {result.Stderr}");
        return result.Stdout;
    }

    public Task<string> McAsync(params string[] args) => McAsync(Container, args);

    /// <summary>A new bucket; with <paramref name="objectLock"/>, versioned with Object Lock and a default retention of a day.</summary>
    public static async Task<string> BucketAsync(IContainer container, bool objectLock = false)
    {
        var bucket = "octopushy-" + Guid.NewGuid().ToString("N")[..12];
        if (objectLock)
        {
            await McAsync(container, "mb", "--with-lock", $"local/{bucket}");
            await McAsync(container, "retention", "set", "--default", "GOVERNANCE", "1d", $"local/{bucket}");
        }
        else
            await McAsync(container, "mb", $"local/{bucket}");
        return bucket;
    }

    public Task<string> BucketAsync(bool objectLock = false) => BucketAsync(Container, objectLock);

    /// <summary>
    /// A user who may list the bucket under <paramref name="prefix"/> and write objects there, and delete them only when
    /// <paramref name="delete"/> is set: the least privilege docs/backups.md shows.
    /// </summary>
    public async Task<(string AccessKeyId, string SecretKey)> UserAsync(string bucket, string prefix, bool delete)
    {
        var id = "user" + Guid.NewGuid().ToString("N")[..12];
        var secret = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(20));
        var actions = delete ? "\"s3:PutObject\", \"s3:AbortMultipartUpload\", \"s3:DeleteObject\"" : "\"s3:PutObject\", \"s3:AbortMultipartUpload\"";
        var policy = $$"""
            {
              "Version": "2012-10-17",
              "Statement": [
                { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": ["arn:aws:s3:::{{bucket}}"],
                  "Condition": { "StringLike": { "s3:prefix": ["{{prefix}}*"] } } },
                { "Effect": "Allow", "Action": [{{actions}}], "Resource": ["arn:aws:s3:::{{bucket}}/{{prefix}}*"] }
              ]
            }
            """;
        await Container.CopyAsync(System.Text.Encoding.UTF8.GetBytes(policy), $"/tmp/{id}.json");
        await McAsync("admin", "user", "add", "local", id, secret);
        await McAsync("admin", "policy", "create", "local", id, $"/tmp/{id}.json");
        await McAsync("admin", "policy", "attach", "local", id, "--user", id);
        return (id, secret);
    }

    /// <summary>A client of the root user, for what the tests put in and read back.</summary>
    public AmazonS3Client Root() => new(new BasicAWSCredentials(RootUser, RootPassword), new AmazonS3Config
    {
        ServiceURL = Endpoint,
        ForcePathStyle = true,
        AuthenticationRegion = "us-east-1",
        RequestChecksumCalculation = RequestChecksumCalculation.WHEN_REQUIRED,
        ResponseChecksumValidation = ResponseChecksumValidation.WHEN_REQUIRED,
    });

    public async Task PutAsync(string bucket, string key, string content)
    {
        using var root = Root();
        var bytes = System.Text.Encoding.UTF8.GetBytes(content);
        await root.PutObjectAsync(new PutObjectRequest
        {
            BucketName = bucket,
            Key = key,
            InputStream = new MemoryStream(bytes),
            MD5Digest = Convert.ToBase64String(MD5.HashData(bytes)),
            UseChunkEncoding = false,
        });
    }

    public async Task<string[]> KeysAsync(string bucket)
    {
        using var root = Root();
        var response = await root.ListObjectsV2Async(new ListObjectsV2Request { BucketName = bucket });
        return (response.S3Objects ?? []).Select(o => o.Key).Order(StringComparer.Ordinal).ToArray();
    }
}

/// <summary>Scheduled backups to an S3-compatible bucket. See docs/backups.md.</summary>
public class BackupS3Tests(PostgresFixture postgres, MinioFixture minio) : IClassFixture<PostgresFixture>, IClassFixture<MinioFixture>
{
    private const string Passphrase = "a passphrase for the schedule";
    private const string Username = "fixture-trust";
    private const string Password = "synthetic trust password";
    private const string ScheduleUrl = "/api/system/backup/schedule";
    private const string Prefix = "nightly/octopushy/";

    private static readonly DateTimeOffset Today = new DateTimeOffset(DateTimeOffset.UtcNow.Date, TimeSpan.Zero).AddDays(2);

    private static DateTimeOffset At(int hour, int day = 0) => Today.AddDays(day).AddHours(hour);

    private static Task<ServerHarness> StartAsync(PostgresFixture postgres, TimeProvider? clock = null) =>
        ServerHarness.StartAsync(postgres, withSecrets: false, clock: clock, settings: new()
        {
            // The directory is never used here: a backup that went to it would fail as missing.
            ["Octopushy:Backups:Directory"] = Path.Combine(Path.GetTempPath(), "octopushy-unused-" + Guid.NewGuid().ToString("N")),
        });

    private static object S3(string endpoint, string? bucket, string? accessKeyId = MinioFixture.RootUser, string? secretKey = MinioFixture.RootPassword,
        string? prefix = Prefix, bool? deleteOld = null, string? pin = null, string? region = null, bool? pathStyle = null) =>
        new { endpoint, region, bucket, prefix, pathStyle, accessKeyId, secretKey, certificateSha256 = pin, deleteOld };

    private static object Settings(object? s3, int keep = 14, string destinationKind = "s3", bool enabled = true, string? passphrase = Passphrase) =>
        new { enabled, schedule = "0 3 * * *", includeSecrets = true, keep, passphrase, password = Password, destinationKind, s3 };

    private static async Task<JsonObject> SaveAsync(HttpClient client, object settings)
    {
        var response = await client.PutAsJsonAsync(ScheduleUrl, settings);
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<JsonObject>())!;
    }

    private static async Task<BackupSchedule> RunNowAsync(ServerHarness server)
    {
        var scheduled = server.Services.GetRequiredService<ScheduledBackups>();
        Assert.True(scheduled.TryStartNow(Username));
        await scheduled.RunNowTask;
        return await ScheduleAsync(server);
    }

    private static Task<BackupSchedule> ScheduleAsync(ServerHarness server) => server.QueryAsync(db => db.BackupSchedules.AsNoTracking().SingleAsync());

    private static string Id(ServerHarness server) => server.Services.GetRequiredService<InstallationId>().Value;

    private static string Name(ServerHarness server, DateTimeOffset at) => $"octopushy-{Id(server)}-{at.UtcDateTime:yyyyMMdd-HHmmss}.opyb";

    private static Task SetScheduleAsync(ServerHarness server, Action<BackupSchedule> change) => server.WithDbAsync(async db =>
    {
        change(await db.BackupSchedules.SingleAsync());
        await db.SaveChangesAsync();
    });

    private static async Task StoreAsync(ServerHarness server, string key, string value)
    {
        await using var scope = server.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<VariableStore>().AddInternalAsync(key, value, Visibilities.Secret, null, CancellationToken.None);
        await scope.ServiceProvider.GetRequiredService<OctopushyDb>().SaveChangesAsync();
    }

    /// <summary>A client signed in now, by the server's clock.</summary>
    private static async Task<HttpClient> SignInAsync(ServerHarness server)
    {
        var client = server.CreateClient();
        (await client.PostAsJsonAsync("/api/auth/login", new { username = Username, password = Password })).EnsureSuccessStatusCode();
        return client;
    }

    [Fact]
    public async Task A_backup_lands_in_the_bucket_and_restores_with_the_passphrase()
    {
        var bucket = await minio.BucketAsync();
        await minio.PutAsync(bucket, Prefix + "octopushy-0123456789ab-20200101-000000.opyb", "another installation's");
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, clock);
        var console = await server.SignedInClientAsync();
        var saved = await SaveAsync(console, Settings(S3(minio.Endpoint, bucket, prefix: "/nightly/octopushy")));
        Assert.Equal(("s3", Prefix, true, true, true), (saved["destinationKind"]!.GetValue<string>(), saved["s3"]!["prefix"]!.GetValue<string>(),
            saved["s3"]!["secretKeySet"]!.GetValue<bool>(), saved["s3"]!["insecure"]!.GetValue<bool>(), saved["s3"]!["pathStyle"]!.GetValue<bool>()));

        clock.Now = At(3, day: 1);
        await server.Services.GetRequiredService<ScheduledBackups>().TickAsync(CancellationToken.None);
        var name = Name(server, At(3, day: 1));
        Assert.Equal([Prefix + "octopushy-0123456789ab-20200101-000000.opyb", Prefix + name], await minio.KeysAsync(bucket));
        var schedule = await ScheduleAsync(server);
        Assert.Equal((name, 0, (string?)null, (string?)null), (schedule.LastSuccessFile, schedule.ConsecutiveFailures, schedule.LastFailureCode, schedule.LastPruneWarning));

        var body = await (await SignInAsync(server)).GetStringAsync(ScheduleUrl);
        Assert.DoesNotContain(MinioFixture.RootPassword, body);
        Assert.DoesNotContain(Passphrase, body);
        var shown = JsonNode.Parse(body)!;
        var destination = shown["destination"]!;
        Assert.Equal(("s3", $"s3://{bucket}/{Prefix}", minio.Endpoint, BackupDestinationStates.Available),
            (destination["kind"]!.GetValue<string>(), destination["location"]!.GetValue<string>(), destination["endpoint"]!.GetValue<string>(),
                destination["state"]!.GetValue<string>()));
        Assert.Null(destination["directory"]);
        Assert.Null(destination["freeBytes"]);
        Assert.Equal(name, shown["files"]![0]!["name"]!.GetValue<string>());
        Assert.Equal(1, shown["otherFiles"]!.GetValue<int>());

        // The change is told with where backups go now, and that a secret key was set, never the key itself.
        var told = await server.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.BackupScheduleChanged));
        Assert.Contains($"The destination changed to s3://{bucket}/{Prefix} at {new Uri(minio.Endpoint).Authority}.", told.Body);
        Assert.Contains("The S3 secret key was changed.", told.Body);
        Assert.DoesNotContain(MinioFixture.RootPassword, told.Body);

        using var root = minio.Root();
        using var response = await root.GetObjectAsync(bucket, Prefix + name);
        var file = Path.Combine(server.DataDirectory, "downloaded.opyb");
        await using (var output = File.Create(file))
            await response.ResponseStream.CopyToAsync(output);
        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        await using var scope = target.Services.CreateAsyncScope();
        await using var input = File.OpenRead(file);
        await using var content = await BackupCipher.OpenAsync(input, Passphrase, CancellationToken.None);
        var manifest = await scope.ServiceProvider.GetRequiredService<SystemBackups>().RestoreAsync(content, CancellationToken.None);
        Assert.Equal((ScheduledBackups.ScheduleUser, true), (manifest.CreatedBy, manifest.IncludesSecrets));
    }

    [Fact]
    public async Task Retention_keeps_the_newest_of_this_installations_objects_and_touches_nothing_else()
    {
        var bucket = await minio.BucketAsync();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, clock);
        var id = Id(server);
        string[] mine = [$"octopushy-{id}-20200101-000000.opyb", $"octopushy-{id}-20200102-000000.opyb", $"octopushy-{id}-20200103-000000.opyb"];
        string[] ahead = [$"octopushy-{id}-20990101-000000.opyb"];
        // Another installation's, a download, what is not a backup, one of its own outside the prefix, and one in a folder below it.
        string[] others =
        [
            Prefix + "octopushy-0123456789ab-20190101-000000.opyb", Prefix + "octopushy-20190101-000000.opyb", Prefix + "notes.txt",
            $"octopushy-{id}-20190101-000000.opyb", $"{Prefix}older/octopushy-{id}-20190101-000000.opyb",
        ];
        foreach (var key in mine.Concat(ahead).Select(n => Prefix + n).Concat(others))
            await minio.PutAsync(bucket, key, "not a backup");
        await SaveAsync(await server.SignedInClientAsync(), Settings(S3(minio.Endpoint, bucket), keep: 2));

        clock.Now = At(3, day: 1);
        var schedule = await RunNowAsync(server);
        var taken = Name(server, At(3, day: 1));
        Assert.Null(schedule.LastFailureCode);
        Assert.Equal(others.Append(Prefix + taken).Append(Prefix + mine[2]).Append(Prefix + ahead[0]).Order(StringComparer.Ordinal), await minio.KeysAsync(bucket));
        Assert.Null(schedule.LastPruneWarning);

        var shown = await server.Services.GetRequiredService<ScheduledBackups>().InspectAsync(CancellationToken.None);
        Assert.Equal([taken, mine[2]], shown.Files.Select(f => f.Name));
        Assert.True(shown.Files[0].Size > 0);
        Assert.Equal(2, shown.OtherFiles);
        Assert.Contains("1 objects carry this installation's id with a time ahead", shown.Destination.Detail);
    }

    [Fact]
    public async Task With_deleting_old_backups_off_the_server_deletes_nothing()
    {
        var bucket = await minio.BucketAsync();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, clock);
        var old = $"{Prefix}octopushy-{Id(server)}-20200101-000000.opyb";
        await minio.PutAsync(bucket, old, "old");
        await SaveAsync(await server.SignedInClientAsync(), Settings(S3(minio.Endpoint, bucket, deleteOld: false), keep: 1));
        Assert.Contains("leaving old backups to the bucket",
            (await server.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.BackupScheduleChanged))).Body);

        clock.Now = At(3, day: 1);
        var schedule = await RunNowAsync(server);
        Assert.Null(schedule.LastFailureCode);
        Assert.Equal([old, Prefix + Name(server, At(3, day: 1))], await minio.KeysAsync(bucket));
    }

    [Fact]
    public async Task A_bucket_with_object_lock_takes_the_backup_and_a_refused_delete_does_not_fail_it()
    {
        var bucket = await minio.BucketAsync(objectLock: true);
        var (accessKeyId, secretKey) = await minio.UserAsync(bucket, Prefix, delete: false);
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, clock);
        var old = $"{Prefix}octopushy-{Id(server)}-20200101-000000.opyb";
        await minio.PutAsync(bucket, old, "old");
        await SaveAsync(await server.SignedInClientAsync(), Settings(S3(minio.Endpoint, bucket, accessKeyId, secretKey), keep: 1));

        clock.Now = At(3, day: 1);
        var schedule = await RunNowAsync(server);
        var taken = Name(server, At(3, day: 1));
        Assert.Equal((taken, (string?)null, 0), (schedule.LastSuccessFile, schedule.LastFailureCode, schedule.ConsecutiveFailures));
        Assert.Equal([old, Prefix + taken], await minio.KeysAsync(bucket));
        Assert.Contains("AccessDenied", schedule.LastPruneWarning);
        Assert.Contains("octopushy-", schedule.LastPruneWarning);
        Assert.DoesNotContain(accessKeyId, schedule.LastPruneWarning);
        var shown = (await (await SignInAsync(server)).GetFromJsonAsync<JsonObject>(ScheduleUrl))!;
        Assert.Equal(schedule.LastPruneWarning, shown["lastRun"]!["pruneWarning"]!.GetValue<string>());

        // Sent in parts, each with its Content-MD5, too.
        server.Services.GetRequiredService<ScheduledBackups>().S3MultipartThreshold = 1;
        clock.Now = At(3, day: 2);
        schedule = await RunNowAsync(server);
        Assert.Equal((Name(server, At(3, day: 2)), (string?)null), (schedule.LastSuccessFile, schedule.LastFailureCode));
    }

    [Fact]
    public async Task A_large_backup_is_sent_in_parts_and_a_failed_upload_leaves_no_parts()
    {
        var bucket = await minio.BucketAsync();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, clock);
        // Random, so the backup is larger than one part of 5 MiB, the least S3 takes.
        await server.SetSecretAsync("lab/large", Convert.ToBase64String(RandomNumberGenerator.GetBytes(4_500_000)));
        await SaveAsync(await server.SignedInClientAsync(), Settings(S3(minio.Endpoint, bucket)));
        var scheduled = server.Services.GetRequiredService<ScheduledBackups>();
        (scheduled.S3MultipartThreshold, scheduled.S3PartSize) = (1024, 5 * 1024 * 1024);

        clock.Now = At(3, day: 1);
        var schedule = await RunNowAsync(server);
        Assert.Null(schedule.LastFailureDetail);
        var shown = await scheduled.InspectAsync(CancellationToken.None);
        Assert.True(Assert.Single(shown.Files).Size > 5 * 1024 * 1024);

        // Parts smaller than S3 takes: the store refuses to complete the upload, and its parts are removed.
        scheduled.S3PartSize = 1024 * 1024;
        clock.Now = At(3, day: 2);
        schedule = await RunNowAsync(server);
        Assert.Equal((BackupScheduleFailures.UploadFailed, 1), (schedule.LastFailureCode, schedule.ConsecutiveFailures));
        Assert.Contains("EntityTooSmall", schedule.LastFailureDetail);
        using var root = minio.Root();
        Assert.Empty((await root.ListMultipartUploadsAsync(bucket)).MultipartUploads ?? []);
        Assert.Single(await minio.KeysAsync(bucket));
    }

    [Fact]
    public async Task Each_way_the_bucket_fails_has_its_code()
    {
        var bucket = await minio.BucketAsync();
        var (accessKeyId, _) = await minio.UserAsync(bucket, Prefix, delete: true);
        await using var server = await StartAsync(postgres);
        await SaveAsync(await server.SignedInClientAsync(), Settings(S3(minio.Endpoint, bucket, accessKeyId, "not the secret key")));
        var scheduled = server.Services.GetRequiredService<ScheduledBackups>();

        async Task<BackupSchedule> ExpectAsync(string code, string state)
        {
            var schedule = await RunNowAsync(server);
            Assert.True(code == schedule.LastFailureCode, $"{schedule.LastFailureCode}: {schedule.LastFailureDetail}");
            Assert.DoesNotContain(accessKeyId, schedule.LastFailureDetail);
            Assert.DoesNotContain("not the secret key", schedule.LastFailureDetail);
            var shown = await scheduled.InspectAsync(CancellationToken.None);
            Assert.True(state == shown.Destination.State, shown.Destination.Detail);
            return schedule;
        }

        var failed = await ExpectAsync(BackupScheduleFailures.AuthFailed, BackupDestinationStates.Error);
        Assert.Contains("SignatureDoesNotMatch", failed.LastFailureDetail);

        await SetScheduleAsync(server, s => s.S3AccessKeyId = "nobody-knows-this-key");
        failed = await ExpectAsync(BackupScheduleFailures.AuthFailed, BackupDestinationStates.Error);
        Assert.Contains("InvalidAccessKeyId", failed.LastFailureDetail);

        await SetScheduleAsync(server, s => (s.S3AccessKeyId, s.S3Bucket) = (MinioFixture.RootUser, "octopushy-no-such-bucket"));
        await StoreAsync(server, ScheduledBackups.S3SecretKeyKey, MinioFixture.RootPassword);
        failed = await ExpectAsync(BackupScheduleFailures.BucketMissing, BackupDestinationStates.Missing);
        Assert.Contains("octopushy-no-such-bucket does not exist", failed.LastFailureDetail);

        using (var listener = new TcpListener(IPAddress.Loopback, 0))
        {
            listener.Start();
            var port = ((IPEndPoint)listener.LocalEndpoint).Port;
            listener.Stop();
            await SetScheduleAsync(server, s => s.S3Endpoint = $"http://127.0.0.1:{port}");
        }

        failed = await ExpectAsync(BackupScheduleFailures.Unreachable, BackupDestinationStates.Error);
        Assert.Contains("connection was refused", failed.LastFailureDetail);

        Assert.Equal(4, (await ScheduleAsync(server)).ConsecutiveFailures);
        var titles = await server.QueryAsync(db => db.Notifications.Where(n => n.Kind == NotificationKinds.BackupFailed).OrderBy(n => n.Id).Select(n => n.Title).ToListAsync());
        Assert.Equal("Backup failed: the S3 endpoint refused the credentials", titles[0]);
        Assert.Equal("Backup failed: the bucket does not exist", titles[2]);
        Assert.Equal("Backup failed: the S3 endpoint cannot be reached", titles[3]);
    }

    [Fact]
    public async Task Without_a_stored_secret_key_after_a_restore_a_backup_fails_with_no_credentials()
    {
        var bucket = await minio.BucketAsync();
        await using var source = await StartAsync(postgres);
        await SaveAsync(await source.SignedInClientAsync(), new
        {
            enabled = true,
            schedule = "0 3 * * *",
            includeSecrets = false,
            keep = 14,
            passphrase = Passphrase,
            password = Password,
            destinationKind = "s3",
            s3 = S3(minio.Endpoint, bucket),
        });
        var schedule = await RunNowAsync(source);
        Assert.Null(schedule.LastFailureCode);

        using var root = minio.Root();
        using var response = await root.GetObjectAsync(bucket, Prefix + schedule.LastSuccessFile);
        var file = Path.Combine(source.DataDirectory, "downloaded.opyb");
        await using (var output = File.Create(file))
            await response.ResponseStream.CopyToAsync(output);
        await using var target = await StartAsync(postgres);
        await using (var scope = target.Services.CreateAsyncScope())
        {
            await using var input = File.OpenRead(file);
            await using var content = await BackupCipher.OpenAsync(input, Passphrase, CancellationToken.None);
            var manifest = await scope.ServiceProvider.GetRequiredService<SystemBackups>().RestoreAsync(content, CancellationToken.None);
            Assert.Contains(ScheduledBackups.S3SecretKeyKey, manifest.OmittedKeys);
        }

        // The settings come along, the key does not, and the schedule is off.
        var restored = await ScheduleAsync(target);
        Assert.Equal((BackupDestinationKinds.S3, bucket, MinioFixture.RootUser, false), (restored.Destination, restored.S3Bucket, restored.S3AccessKeyId, restored.Enabled));
        Assert.False(await target.QueryAsync(db => ScheduledBackups.S3SecretKeySetAsync(db, CancellationToken.None)));
        // Without secrets the passphrase is left out too; a new one is set, and the secret key is still missing.
        await StoreAsync(target, ScheduledBackups.PassphraseKey, Passphrase);
        schedule = await RunNowAsync(target);
        Assert.Equal(BackupScheduleFailures.NoCredentials, schedule.LastFailureCode);
        Assert.Equal("Backup failed: no S3 secret key is stored",
            (await target.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.BackupFailed))).Title);
        var shown = await target.Services.GetRequiredService<ScheduledBackups>().InspectAsync(CancellationToken.None);
        Assert.Equal(BackupDestinationStates.Error, shown.Destination.State);
        Assert.Contains("No S3 secret key is stored", shown.Destination.Detail);
    }

    [Fact]
    public async Task A_bucket_without_its_settings_fails_and_never_falls_back_to_the_directory()
    {
        var bucket = await minio.BucketAsync();
        await using var server = await StartAsync(postgres);
        await SaveAsync(await server.SignedInClientAsync(), Settings(S3(minio.Endpoint, bucket)));
        await SetScheduleAsync(server, s => s.S3Bucket = null);

        // The directory does not exist, so a backup that went to it would fail as directory-missing instead.
        var schedule = await RunNowAsync(server);
        Assert.Equal(BackupScheduleFailures.NoCredentials, schedule.LastFailureCode);
        Assert.Empty(await minio.KeysAsync(bucket));
    }

    public static TheoryData<string, string> Refused => new()
    {
        { """{ "endpoint": "ftp://s3.example.com", "bucket": "backups", "accessKeyId": "id", "secretKey": "key" }""", "http or https" },
        { """{ "endpoint": "https://s3.example.com/backups", "bucket": "backups", "accessKeyId": "id", "secretKey": "key" }""", "without a path" },
        { """{ "endpoint": "https://s3.example.com?x=1", "bucket": "backups", "accessKeyId": "id", "secretKey": "key" }""", "without a path" },
        { """{ "endpoint": "https://id:key@s3.example.com", "bucket": "backups", "accessKeyId": "id", "secretKey": "key" }""", "Leave credentials out" },
        { """{ "endpoint": "s3.example.com", "bucket": "backups", "accessKeyId": "id", "secretKey": "key" }""", "http or https" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "Backups", "accessKeyId": "id", "secretKey": "key" }""", "not a bucket name" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "a..b", "accessKeyId": "id", "secretKey": "key" }""", "not a bucket name" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "192.168.1.10", "accessKeyId": "id", "secretKey": "key" }""", "not a bucket name" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "xn--backups", "accessKeyId": "id", "secretKey": "key" }""", "not a bucket name" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "backups", "prefix": "a/../b", "accessKeyId": "id", "secretKey": "key" }""", ". or .. parts" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "backups", "prefix": "a//b", "accessKeyId": "id", "secretKey": "key" }""", ". or .. parts" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "backups", "prefix": "a b", "accessKeyId": "id", "secretKey": "key" }""", "Write the prefix with" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "backups", "accessKeyId": "id", "secretKey": "key", "certificateSha256": "abcd" }""", "64 hex digits" },
        { """{ "endpoint": "http://s3.example.com", "bucket": "backups", "accessKeyId": "id", "secretKey": "key", "certificateSha256": "AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD:AB:CD" }""", "needs an https endpoint" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "backups", "accessKeyId": "has space", "secretKey": "key" }""", "not an access key ID" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "backups", "accessKeyId": "id", "secretKey": "  " }""", "Give the secret key" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "backups", "accessKeyId": "id" }""", "Give the S3 secret key" },
        { """{ "endpoint": "https://s3.example.com", "bucket": "backups", "accessKeyId": "id", "secretKey": "key", "sessionToken": "t" }""", "" },
    };

    [Theory]
    [MemberData(nameof(Refused))]
    public async Task S3_settings_that_cannot_be_used_are_refused(string s3, string problem)
    {
        await using var server = await StartAsync(postgres);
        var console = await server.SignedInClientAsync();
        var body = JsonNode.Parse(System.Text.Json.JsonSerializer.Serialize(Settings(null)))!.AsObject();
        body["s3"] = JsonNode.Parse(s3);
        var response = await console.PutAsJsonAsync(ScheduleUrl, body);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        if (problem.Length > 0)
            Assert.Contains(problem, JsonNode.Parse(await response.Content.ReadAsStringAsync())!["title"]!.GetValue<string>());
        Assert.Equal(0, await server.QueryAsync(db => db.BackupSchedules.CountAsync()));
        Assert.False(await server.QueryAsync(db => db.StoreEntries.AnyAsync(e => e.Key == ScheduledBackups.S3SecretKeyKey)));
    }

    [Fact]
    public async Task The_secret_key_is_kept_when_left_out_and_the_bucket_needs_its_settings()
    {
        var bucket = await minio.BucketAsync();
        await using var server = await StartAsync(postgres);
        var console = await server.SignedInClientAsync();
        Assert.Equal(HttpStatusCode.BadRequest, (await console.PutAsJsonAsync(ScheduleUrl, Settings(null))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await console.PutAsJsonAsync(ScheduleUrl, Settings(null, destinationKind: "ftp"))).StatusCode);

        // S3 settings saved while the directory is used are kept, with a pin given with colons and capitals.
        var pin = string.Join(':', Enumerable.Repeat("AB", 32));
        var saved = await SaveAsync(console, Settings(S3("https://S3.Example.com:443/", bucket, pin: pin, region: "eu-west-3"), destinationKind: "directory"));
        Assert.Equal(("directory", "https://s3.example.com", "eu-west-3", string.Concat(Enumerable.Repeat("ab", 32)), false),
            (saved["destinationKind"]!.GetValue<string>(), saved["s3"]!["endpoint"]!.GetValue<string>(), saved["s3"]!["region"]!.GetValue<string>(),
                saved["s3"]!["certificateSha256"]!.GetValue<string>(), saved["s3"]!["insecure"]!.GetValue<bool>()));
        Assert.Equal("directory", saved["destination"]!["kind"]!.GetValue<string>());

        // Switching to the bucket keeps the stored secret key; the settings are left out of the change.
        saved = await SaveAsync(console, Settings(null));
        Assert.Equal(("s3", true), (saved["destinationKind"]!.GetValue<string>(), saved["s3"]!["secretKeySet"]!.GetValue<bool>()));
        Assert.Equal(1, await server.QueryAsync(async db => (await db.StoreEntries.SingleAsync(e => e.Key == ScheduledBackups.S3SecretKeyKey)).CurrentVersion));
        Assert.DoesNotContain(MinioFixture.RootPassword, saved.ToJsonString());
        var told = await server.QueryAsync(db => db.Notifications.Where(n => n.Kind == NotificationKinds.BackupScheduleChanged).OrderBy(n => n.Id).Select(n => n.Body).ToListAsync());
        Assert.Contains($"The destination changed to s3://{bucket}/{Prefix} at s3.example.com.", told[^1]);
        Assert.DoesNotContain("secret key was changed", told[^1]);
    }

    [Fact]
    public async Task A_pinned_certificate_is_trusted_by_its_sha256_alone()
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var request = new CertificateRequest("CN=nas.home.arpa", key, HashAlgorithmName.SHA256);
        using var certificate = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(30));
        var container = await MinioFixture.StartAsync(certificate);
        try
        {
            var bucket = await MinioFixture.BucketAsync(container);
            var endpoint = MinioFixture.EndpointOf(container, "https");
            var pin = Convert.ToHexString(SHA256.HashData(certificate.RawData));
            await using var server = await StartAsync(postgres);
            await SaveAsync(await server.SignedInClientAsync(), Settings(S3(endpoint, bucket, pin: pin)));
            var schedule = await RunNowAsync(server);
            Assert.True(schedule.LastFailureCode is null, schedule.LastFailureDetail);
            Assert.Equal(BackupDestinationStates.Available, (await server.Services.GetRequiredService<ScheduledBackups>().InspectAsync(CancellationToken.None)).Destination.State);

            var other = string.Concat(Enumerable.Repeat("0", 64));
            await SetScheduleAsync(server, s => s.S3CertificateSha256 = other);
            schedule = await RunNowAsync(server);
            Assert.Equal(BackupScheduleFailures.Unreachable, schedule.LastFailureCode);
            Assert.Contains($"has the SHA-256 {pin.ToLowerInvariant()}, not the pinned one", schedule.LastFailureDetail);

            // Without a pin the chain is checked, and a certificate the store made itself is not trusted.
            await SetScheduleAsync(server, s => s.S3CertificateSha256 = null);
            schedule = await RunNowAsync(server);
            Assert.Equal(BackupScheduleFailures.Unreachable, schedule.LastFailureCode);
            Assert.Contains("is not trusted", schedule.LastFailureDetail);
            Assert.Contains(pin.ToLowerInvariant(), schedule.LastFailureDetail);
        }
        finally
        {
            await container.DisposeAsync();
        }
    }

    /// <summary>
    /// Every upload request carries its <c>Content-MD5</c>, as Object Lock requires, and none of the flexible checksum headers or
    /// chunked signing several S3-compatible stores refuse. A local listener answers as a store would and keeps what it was sent.
    /// </summary>
    [Fact]
    public async Task Uploads_carry_their_content_md5_and_no_other_checksum()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var requests = new List<(string Line, Dictionary<string, string> Headers, byte[] Body)>();
        using var stop = new CancellationTokenSource();
        var serving = Task.Run(async () =>
        {
            while (!stop.IsCancellationRequested)
            {
                using var client = await listener.AcceptTcpClientAsync(stop.Token);
                await using var stream = client.GetStream();
                while (await ReadRequestAsync(stream) is { } request)
                {
                    lock (requests)
                        requests.Add(request);
                    var reply = request.Line.StartsWith("POST", StringComparison.Ordinal) && request.Line.Contains("uploads", StringComparison.Ordinal)
                        ? "<InitiateMultipartUploadResult><Bucket>backups</Bucket><Key>k</Key><UploadId>u1</UploadId></InitiateMultipartUploadResult>"
                        : request.Line.StartsWith("POST", StringComparison.Ordinal)
                            ? "<CompleteMultipartUploadResult><Bucket>backups</Bucket><Key>k</Key><ETag>\"e\"</ETag></CompleteMultipartUploadResult>"
                            : "";
                    var bytes = System.Text.Encoding.UTF8.GetBytes(reply);
                    await stream.WriteAsync(System.Text.Encoding.ASCII.GetBytes(
                        $"HTTP/1.1 200 OK\r\nETag: \"{Convert.ToHexStringLower(MD5.HashData(request.Body))}\"\r\nContent-Type: application/xml\r\nContent-Length: {bytes.Length}\r\n\r\n"));
                    await stream.WriteAsync(bytes);
                }
            }
        });

        var staged = Path.Combine(Path.GetTempPath(), "octopushy-staged-" + Guid.NewGuid().ToString("N"));
        await File.WriteAllBytesAsync(staged, RandomNumberGenerator.GetBytes(2500));
        try
        {
            var settings = new BackupS3Settings($"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}", "us-east-1", "backups", "p/", true, "id", null, true);
            using (var whole = new S3Destination(settings, "secret", new BackupNames("0123456789ab"), Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance))
                await whole.WriteAsync(staged, "one.opyb", CancellationToken.None);
            using (var parts = new S3Destination(settings, "secret", new BackupNames("0123456789ab"), Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance,
                       multipartThreshold: 1000, partSize: 1000))
                await parts.WriteAsync(staged, "two.opyb", CancellationToken.None);
        }
        finally
        {
            File.Delete(staged);
            await stop.CancelAsync();
            listener.Stop();
            await Task.WhenAny(serving, Task.Delay(1000));
        }

        var puts = requests.Where(r => r.Line.StartsWith("PUT", StringComparison.Ordinal)).ToList();
        Assert.Equal([2500, 1000, 1000, 500], puts.Select(r => r.Body.Length));
        Assert.StartsWith("PUT /backups/p/one.opyb ", puts[0].Line);
        foreach (var (line, headers, body) in puts)
        {
            Assert.True(headers.TryGetValue("content-md5", out var md5), line);
            Assert.Equal(Convert.ToBase64String(MD5.HashData(body)), md5);
            Assert.DoesNotContain(headers.Keys, k => k.StartsWith("x-amz-checksum-", StringComparison.Ordinal) || k == "x-amz-sdk-checksum-algorithm"
                || k == "x-amz-trailer");
            Assert.False(headers.TryGetValue("content-encoding", out var encoding) && encoding.Contains("aws-chunked"), line);
        }
    }

    /// <summary>One HTTP/1.1 request, its body read by its length or its chunks; null when the connection closed.</summary>
    private static async Task<(string Line, Dictionary<string, string> Headers, byte[] Body)?> ReadRequestAsync(NetworkStream stream)
    {
        async Task<string?> LineAsync()
        {
            var bytes = new List<byte>();
            var one = new byte[1];
            while (await stream.ReadAsync(one) == 1)
            {
                if (one[0] == '\n')
                    return System.Text.Encoding.ASCII.GetString(bytes.ToArray()).TrimEnd('\r');
                bytes.Add(one[0]);
            }

            return null;
        }

        async Task<byte[]> ExactlyAsync(int count)
        {
            var buffer = new byte[count];
            await stream.ReadExactlyAsync(buffer);
            return buffer;
        }

        if (await LineAsync() is not { Length: > 0 } line)
            return null;
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        while (await LineAsync() is { Length: > 0 } header)
        {
            var colon = header.IndexOf(':');
            headers[header[..colon].Trim().ToLowerInvariant()] = header[(colon + 1)..].Trim();
        }

        if (headers.TryGetValue("expect", out var expect) && expect.Contains("100-continue", StringComparison.OrdinalIgnoreCase))
            await stream.WriteAsync("HTTP/1.1 100 Continue\r\n\r\n"u8.ToArray());
        var body = new MemoryStream();
        if (headers.TryGetValue("content-length", out var length))
            body.Write(await ExactlyAsync(int.Parse(length, System.Globalization.CultureInfo.InvariantCulture)));
        else if (headers.TryGetValue("transfer-encoding", out var encoding) && encoding.Contains("chunked"))
        {
            while (int.Parse((await LineAsync())!.Split(';')[0], System.Globalization.NumberStyles.HexNumber) is var size and > 0)
            {
                body.Write(await ExactlyAsync(size));
                await LineAsync();
            }

            await LineAsync();
        }

        return (line, headers, body.ToArray());
    }

    [Fact]
    public void A_pin_matches_only_its_own_certificate()
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var one = new CertificateRequest("CN=one", key, HashAlgorithmName.SHA256).CreateSelfSigned(DateTimeOffset.UtcNow, DateTimeOffset.UtcNow.AddDays(1));
        using var two = new CertificateRequest("CN=two", key, HashAlgorithmName.SHA256).CreateSelfSigned(DateTimeOffset.UtcNow, DateTimeOffset.UtcNow.AddDays(1));
        var pin = S3CertificateCheck.Fingerprint(one);
        Assert.True(S3CertificateCheck.Matches(one, pin));
        Assert.False(S3CertificateCheck.Matches(two, pin));
        Assert.False(S3CertificateCheck.Matches(null, pin));

        // A pin replaces the chain check; without one, the chain decides.
        var pinned = new S3CertificateCheck(pin);
        Assert.True(pinned.Validate(one, System.Net.Security.SslPolicyErrors.RemoteCertificateChainErrors));
        Assert.False(pinned.Validate(two, System.Net.Security.SslPolicyErrors.None));
        Assert.Equal(S3CertificateCheck.Fingerprint(two), pinned.Refused);
        var chain = new S3CertificateCheck(null);
        Assert.True(chain.Validate(one, System.Net.Security.SslPolicyErrors.None));
        Assert.False(chain.Validate(one, System.Net.Security.SslPolicyErrors.RemoteCertificateChainErrors));
    }
}
