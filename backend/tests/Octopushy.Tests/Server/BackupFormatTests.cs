using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Octopushy.Server.Backups;
using Octopushy.Server.Data;

namespace Octopushy.Tests.Server;

/// <summary>The backup file format and registry, without a database. The restores themselves are in <see cref="BackupTests"/>.</summary>
public class BackupFormatTests
{
    private const string Passphrase = "correct horse battery";
    private const int Frame = 5 + BackupCipher.ChunkSize + 16;

    private static async Task<byte[]> EncryptAsync(byte[] content, string passphrase = Passphrase)
    {
        using var output = new MemoryStream();
        await using (var encrypted = await BackupCipher.StartAsync(output, passphrase, CancellationToken.None))
        {
            await encrypted.WriteAsync(content);
            await encrypted.FinishAsync(CancellationToken.None);
        }

        return output.ToArray();
    }

    private static async Task<byte[]> DecryptAsync(byte[] file, string passphrase = Passphrase)
    {
        await using var content = await BackupCipher.OpenAsync(new MemoryStream(file), passphrase, CancellationToken.None);
        using var plain = new MemoryStream();
        await content.CopyToAsync(plain);
        return plain.ToArray();
    }

    private static async Task<string> FailureAsync(byte[] file, string passphrase = Passphrase) =>
        (await Assert.ThrowsAsync<BackupException>(() => DecryptAsync(file, passphrase))).Failure;

    private static int HeaderLength(byte[] file) => 8 + 4 + BinaryPrimitives.ReadInt32BigEndian(file.AsSpan(8)) + 32;

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(BackupCipher.ChunkSize)]
    [InlineData(2 * BackupCipher.ChunkSize + 5)]
    public async Task Content_comes_back_as_written_whatever_its_length(int length)
    {
        var content = RandomNumberGenerator.GetBytes(length);
        var file = await EncryptAsync(content);
        Assert.Equal(content, await DecryptAsync(file));
    }

    [Fact]
    public async Task A_wrong_passphrase_is_told_apart_from_damage()
    {
        var file = await EncryptAsync(RandomNumberGenerator.GetBytes(100));
        Assert.Equal(BackupFailures.WrongPassphrase, await FailureAsync(file, "another passphrase"));
    }

    [Fact]
    public async Task A_changed_header_byte_is_a_damaged_header()
    {
        var file = await EncryptAsync(RandomNumberGenerator.GetBytes(100));
        file[20] ^= 1;
        Assert.Equal(BackupFailures.DamagedHeader, await FailureAsync(file));
    }

    [Fact]
    public async Task A_header_rewritten_with_its_checksum_still_fails_every_part()
    {
        var file = await EncryptAsync(RandomNumberGenerator.GetBytes(100));
        var header = HeaderLength(file);
        var json = JsonNode.Parse(file.AsSpan(12, header - 12 - 32))!;
        json["chunkSize"] = 32 * 1024;
        Assert.Equal(BackupFailures.Corrupt, await FailureAsync(WithHeader(file, json)));
    }

    [Fact]
    public async Task A_backup_from_a_later_format_is_refused_as_such()
    {
        var file = await EncryptAsync(RandomNumberGenerator.GetBytes(100));
        var json = JsonNode.Parse(file.AsSpan(12, HeaderLength(file) - 12 - 32))!;
        json["formatVersion"] = BackupCipher.FormatVersion + 1;
        var failure = await Assert.ThrowsAsync<BackupException>(() => DecryptAsync(WithHeader(file, json)));
        Assert.Equal(BackupFailures.NewerFormat, failure.Failure);
    }

    private static byte[] WithHeader(byte[] file, JsonNode json)
    {
        var bytes = System.Text.Encoding.UTF8.GetBytes(json.ToJsonString());
        var prefix = new byte[12 + bytes.Length];
        file.AsSpan(0, 8).CopyTo(prefix);
        BinaryPrimitives.WriteInt32BigEndian(prefix.AsSpan(8), bytes.Length);
        bytes.CopyTo(prefix, 12);
        return [.. prefix, .. SHA256.HashData(prefix), .. file.AsSpan(HeaderLength(file))];
    }

    [Fact]
    public async Task A_changed_byte_in_a_part_fails_authentication()
    {
        var file = await EncryptAsync(RandomNumberGenerator.GetBytes(3 * BackupCipher.ChunkSize));
        file[HeaderLength(file) + Frame + 100] ^= 0x40;
        Assert.Equal(BackupFailures.Corrupt, await FailureAsync(file));
    }

    [Fact]
    public async Task A_file_cut_inside_a_part_or_before_its_last_part_is_truncated()
    {
        var file = await EncryptAsync(RandomNumberGenerator.GetBytes(2 * BackupCipher.ChunkSize + 10));
        var header = HeaderLength(file);
        Assert.Equal(BackupFailures.Truncated, await FailureAsync(file[..^10]));
        Assert.Equal(BackupFailures.Truncated, await FailureAsync(file[..(header + 2 * Frame)]));
        Assert.Equal(BackupFailures.Truncated, await FailureAsync(file[..(header + 3)]));
        Assert.Equal(BackupFailures.Truncated, await FailureAsync(file[..(header - 3)]));
    }

    [Fact]
    public async Task Parts_out_of_order_or_after_the_last_fail()
    {
        var file = await EncryptAsync(RandomNumberGenerator.GetBytes(2 * BackupCipher.ChunkSize + 10));
        var header = HeaderLength(file);
        byte[] swapped = [.. file[..header], .. file[(header + Frame)..(header + 2 * Frame)], .. file[header..(header + Frame)], .. file[(header + 2 * Frame)..]];
        Assert.Equal(BackupFailures.Corrupt, await FailureAsync(swapped));
        Assert.Equal(BackupFailures.Corrupt, await FailureAsync([.. file, 0]));
        // A last part marked as not last no longer authenticates.
        var unmarked = file.ToArray();
        unmarked[header + 2 * Frame] = 0;
        Assert.Equal(BackupFailures.Corrupt, await FailureAsync(unmarked));
    }

    [Fact]
    public async Task Anything_else_is_not_a_backup_and_a_short_passphrase_is_refused()
    {
        Assert.Equal(BackupFailures.NotABackup, await FailureAsync("PGDMP custom dump"u8.ToArray()));
        await Assert.ThrowsAsync<ArgumentException>(() => EncryptAsync([], "short"));
    }

    private static IModel Model() => new OctopushyDb(new DbContextOptionsBuilder<OctopushyDb>()
        .UseNpgsql("Host=unused").UseSnakeCaseNamingConvention().Options).Model;

    [Fact]
    public void Every_entity_is_either_in_a_backup_or_left_out_with_a_reason()
    {
        var included = BackupRegistry.Included.Select(s => s.EntityType).ToList();
        Assert.Equal(included.Count, included.Distinct().Count());
        Assert.Equal(BackupRegistry.Included.Count, BackupRegistry.Included.Select(s => s.Name).Distinct().Count());
        Assert.Empty(included.Intersect(BackupRegistry.Excluded.Keys));
        var unclassified = Model().GetEntityTypes().Select(e => e.ClrType)
            .Where(t => !included.Contains(t) && !BackupRegistry.Excluded.ContainsKey(t)).Select(t => t.Name).ToList();
        Assert.True(unclassified.Count == 0,
            $"Add {string.Join(", ", unclassified)} to BackupRegistry.Included or BackupRegistry.Excluded, and see docs/backups.md.");
        Assert.All(BackupRegistry.Excluded.Values, reason => Assert.False(string.IsNullOrWhiteSpace(reason)));
    }

    [Fact]
    public void Each_included_entity_comes_after_what_its_foreign_keys_name()
    {
        var model = Model();
        var order = BackupRegistry.Included.Select(s => s.EntityType).ToList();
        foreach (var section in BackupRegistry.Included)
        {
            foreach (var key in model.FindEntityType(section.EntityType)!.GetForeignKeys())
            {
                var principal = order.IndexOf(key.PrincipalEntityType.ClrType);
                Assert.True(principal >= 0, $"{section.Name} has a foreign key to {key.PrincipalEntityType.ClrType.Name}, which a backup leaves out.");
                Assert.True(principal < order.IndexOf(section.EntityType), $"{section.Name} comes before {key.PrincipalEntityType.ClrType.Name}.");
            }
        }
    }

    /// <summary>
    /// What format 1 writes. When this fails, an included entity changed: bump BackupCipher.FormatVersion, bring rows of the
    /// older format forward in BackupSection.Upgrade, and write the new shape here.
    /// </summary>
    private const string ShapeV1 = """
        users: CreatedAt DateTimeOffset, Id Int32, PasswordHash String, SessionStamp Guid, Username String
        operator-tokens: CreatedAt DateTimeOffset, ExpiresAt DateTimeOffset, Id Guid, Name String, RevokedAt DateTimeOffset?, TokenHash String, UserId Int32
        repository-settings: Branch String, ConfirmedWorkflowsCredentialKey String?, ConfirmedWorkflowsCredentialVersion Int32?, ConfirmedWorkflowsRepository String?, CredentialKind String, CredentialUsername String?, HeadCommit String?, HeadRevisionId Guid?, Id Int32, LastFetchAt DateTimeOffset?, LastFetchError String?, PendingWorkflowsCommit String?, PendingWorkflowsCredentialKey String?, PendingWorkflowsCredentialVersion Int32?, PendingWorkflowsRepository String?, PollSeconds Int32, SourceId Guid, UpdatedAt DateTimeOffset, Url String?, WorkflowsConfirmedAt DateTimeOffset?, WorkflowsConfirmedBy String?, WorkflowsLastFetchAt DateTimeOffset?, WorkflowsLastFetchError String?, WorkflowsRepository String?
        installation-trusts: Address String, Endpoints List<String>, ObservedOnly Boolean, TrustedAt DateTimeOffset, TrustedBy String
        workflow-releases: Commit String, DeletedAt DateTimeOffset?, FirstSeenAt DateTimeOffset, Major Int32, Minor Int32, MovedAt DateTimeOffset?, MovedTo String?, Problem String?, Repository String, WorkflowId String
        resources: Address String, AppliedAt DateTimeOffset?, AppliedInputsHash String?, AppliedRevisionId Guid?, AttachedAt DateTimeOffset?, AttachedBy String?, BoundAt DateTimeOffset?, BoundInstallation String?, BoundVmid Int32?, CheckedAt DateTimeOffset?, CheckedInputsHash String?, CheckedRevisionId Guid?, Definition String?, DefinitionFile String?, DesiredInputsHash String?, DesiredOccurrence Guid?, DesiredRevisionId Guid?, DetachedAt DateTimeOffset?, DetachedBy String?, FirstSeenAt DateTimeOffset, Id Guid, Issues String, Kind String, Lab String, LastRevisionId Guid?, MissingSince DateTimeOffset?, ObserveBlockReason String?, ObserveError String?, ObserveErrorAt DateTimeOffset?, ObserveRequestedAt DateTimeOffset?, ObservedOnly Boolean, ObservedOnlyEndpoints List<String>, ObservedOnlyStoreKeys List<String>, Outputs String?, ParentAddress String?, ProvisionWaiting String?, ReservationAppliedAt DateTimeOffset?, ReservedAt DateTimeOffset?, ReservedInstallation String?, ReservedNode String?, ReservedVmid Int32?, RetiredAt DateTimeOffset?, SyncedInputsHash String?, Valid Boolean, VerifiedAt DateTimeOffset?, Workflow String?
        guest-configurations: AppliedAction String?, AppliedAt DateTimeOffset?, AppliedHash String?, AppliedRevisionId Guid?, DesiredHash String?, DesiredRevisionId Guid?, DiskReport String?, PeerReports String?, ProposedHash String?, Reports String?, ResourceId Guid, SecretVersions String?, Snapshot String?
        guest-schedules: Action String, Cron String, LastRunId Guid?, LastSlot DateTimeOffset, Note String?, NoteAt DateTimeOffset?, ResourceId Guid
        guest-access-keys: AuthorizedAt DateTimeOffset?, Bootstrap Boolean, CreatedAt DateTimeOffset, Fingerprint String, LastUsedAt DateTimeOffset?, LastUsedRunId Guid?, PromotedAt DateTimeOffset?, PromotedBy String?, PromotionEvidence String?, ProvisionedAt DateTimeOffset?, PublicKey String, RemovedAt DateTimeOffset?, ResourceId Guid, VerifiedAt DateTimeOffset?, VerifiedRunId Guid?, Version Int32
        guest-host-keys: CreatedAt DateTimeOffset, DeliveredAt DateTimeOffset?, DeliveredRunId Guid?, Fingerprint String, PublicKey String, ResourceId Guid, SpentAt DateTimeOffset?, SpentRunId Guid?, Version Int32
        installation-snippet-keys: CreatedAt DateTimeOffset, Fingerprint String, Installation String, PublicKey String
        store-entries: CreatedAt DateTimeOffset, CurrentVersion Int32, Description String?, Key String, LatestVersion Int32, PurgeExcluded Boolean, UpdatedAt DateTimeOffset, Visibility String
        store-versions: ActivatedAt DateTimeOffset?, ActivatedBy String?, ActivationNote String?, CreatedAt DateTimeOffset, GenerationId Guid?, Key String, RevocationNote String?, RevokedAt DateTimeOffset?, RevokedBy String?, Value Byte[] (plaintext), Version Int32
        deleted-store-keys: DeletedAt DateTimeOffset, DeletedBy String, Key String, LatestVersion Int32
        tofu-states: HeadVersion Int32, LockAttemptId Guid?, LockedAt DateTimeOffset?, ResourceId Guid, Stage String
        tofu-state-versions: AttemptId Guid?, CreatedAt DateTimeOffset, Id Guid, Lineage String, ResourceCount Int32, ResourceId Guid, RestoredBy String?, RestoredFrom Int32?, Serial Int64, Sha256 String, Size Int32, Stage String, UpdatedAt DateTimeOffset, Value Byte[] (plaintext), Version Int32
        agents: CertificateExpiresAt DateTimeOffset, CertificateSerial String, ConnectedAt DateTimeOffset?, Disabled Boolean, Draining Boolean, EnrolledAt DateTimeOffset, Executors String[], Id Guid, Labels String[], LastSeenAt DateTimeOffset?, MaxConcurrency Int32, Name String, OfflineNotifiedAt DateTimeOffset?, PreviousCertificateSerial String?, ToolRuntime String?, Unavailable String?, UpdateBaselineConnection Guid?, UpdateChangeId Guid?, UpdateDetail String?, UpdateFailure String?, UpdateHold String?, UpdateHoldAttemptId Guid?, UpdatePaused Boolean, UpdatePreviousExecutors String[]?, UpdatePreviousVersion String?, UpdateReleasedAt DateTimeOffset?, UpdateRequestedAt DateTimeOffset?, UpdateRequestedBy String?, UpdateResourceId Guid?, UpdateRevert Boolean, UpdateState String?, UpdateTargetVersion String?, Version String?
        uptime-checks: Agent String?, CheckedAt DateTimeOffset, Detail String?, ElapsedMs Int32?, Key String, Since DateTimeOffset, Up Boolean
        service-icons: ContentType String?, Name String?, Picture Byte[]?, ResourceId Guid, SetAt DateTimeOffset
        webhook: Attempts Int32, Dropped Int64, Enabled Boolean, Generation Int32, Host String?, Id Int32, Kinds String[], LastAttemptAt DateTimeOffset?, LastDelivered Boolean, LastDeliveredAt DateTimeOffset?, LastEventId Int64?, LastResult String?, LastStatus Int32?, NextAttemptAt DateTimeOffset?, Position Int64, Refusals Int32, StoppedAt DateTimeOffset?, UpdatedAt DateTimeOffset
        backup-schedule: ChangedAt DateTimeOffset, ChangedBy String?, ConsecutiveFailures Int32, Cron String, Destination String, Enabled Boolean, Id Int32, IncludeSecrets Boolean, Keep Int32, LastAttemptAt DateTimeOffset?, LastFailureAt DateTimeOffset?, LastFailureCode String?, LastFailureDetail String?, LastPruneWarning String?, LastSuccessAt DateTimeOffset?, LastSuccessFile String?, S3AccessKeyId String?, S3Bucket String?, S3CertificateSha256 String?, S3DeleteOld Boolean, S3Endpoint String?, S3PathStyle Boolean, S3Prefix String, S3Region String, Timezone String
        """;

    [Fact]
    public void The_shape_of_what_a_backup_holds_changes_only_with_its_format()
    {
        Assert.Equal(1, BackupCipher.FormatVersion);
        var shape = BackupRegistry.Shape(Model());
        Assert.True(shape == ShapeV1.ReplaceLineEndings("\n"), $"The backup's shape changed. It is now:\n{shape}");
    }
}
